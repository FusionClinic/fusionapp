import { NextResponse } from "next/server";
import { createClient } from "@/utils/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import {
  sendBookingNotificationEmails,
  sendPaymentNotificationEmails,
} from "@/app/actions/send-email";
import {
  getBrazilDatePartsFromIso,
  isBookingSlotBlockedByHoliday,
} from "@/utils/brazil-holidays";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createAdminClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: { persistSession: false },
  },
);

function getAsaasConfig() {
  const rawKey =
    process.env.ASAAS_API_KEY ||
    process.env.ASAAS_ACCESS_TOKEN ||
    process.env.ASAAS_TOKEN ||
    "";
  let apiKey = rawKey.trim().replace(/^["']|["']$/g, "");
  if (!apiKey) {
    throw new Error(
      "A variável ASAAS_API_KEY está vazia no seu ficheiro .env. Adicione ASAAS_API_KEY='$aact_...' e reinicie o servidor.",
    );
  }
  if (apiKey.startsWith("::") || apiKey.startsWith(":")) {
    throw new Error(
      "O Next.js cortou o início '$aact' da sua chave no .env! Coloque a chave entre ASPAS SIMPLES no .env (ex: ASAAS_API_KEY='$aact_...') e reinicie o terminal.",
    );
  }
  if (apiKey.startsWith("\\$")) {
    apiKey = apiKey.slice(1);
  }
  const isSandboxKey = apiKey.toLowerCase().includes("hmlg");
  const envUrl = (process.env.ASAAS_API_URL || "").trim().replace(/\/+$/, "");
  let apiUrl = envUrl;
  if (!apiUrl) {
    apiUrl = isSandboxKey
      ? "https://sandbox.asaas.com/api/v3"
      : "https://api.asaas.com/v3";
  } else if (isSandboxKey && !apiUrl.includes("sandbox")) {
    apiUrl = "https://sandbox.asaas.com/api/v3";
  } else if (
    !isSandboxKey &&
    apiUrl.includes("sandbox") &&
    apiKey.includes("prod")
  ) {
    apiUrl = "https://api.asaas.com/v3";
  }
  return { apiKey, apiUrl };
}

function getNextMonthDateIso(): string {
  return new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .split("T")[0];
}

async function syncCouponUsesForConfirmedBookings(bookingIds: string[]) {
  try {
    if (!bookingIds || bookingIds.length === 0) return;

    const { data: confirmedBookings } = await supabaseAdmin
      .from("bookings")
      .select(
        "id, user_id, room_id, start_time, total_cost, agreed_value_brl, booking_origin, status, created_at",
      )
      .in("id", bookingIds)
      .in("status", ["confirmed", "in_progress", "completed"]);

    if (!confirmedBookings || confirmedBookings.length === 0) return;

    const taggedBookings = confirmedBookings.filter((b: any) => {
      const origin = String(b.booking_origin || "");
      return origin.startsWith("campaign_") || origin.startsWith("coupon_");
    });

    if (taggedBookings.length === 0) return;

    const roomIds = Array.from(
      new Set(taggedBookings.map((b: any) => b.room_id).filter(Boolean)),
    );
    const { data: roomsData } = await supabaseAdmin
      .from("rooms")
      .select("id, address_details")
      .in("id", roomIds);
    const roomsMap = new Map<string, any>(
      (roomsData || []).map((r: any) => [r.id, r]),
    );

    const affectedCouponIds = new Set<string>();

    for (const b of taggedBookings) {
      const origin = String(b.booking_origin || "");
      const couponId = origin.replace(/^campaign_|^coupon_/, "").trim();
      if (!couponId) continue;

      const { data: existingUse } = await supabaseAdmin
        .from("coupon_uses")
        .select("id")
        .eq("coupon_id", couponId)
        .eq("booking_id", b.id)
        .limit(1);

      if (existingUse && existingUse.length > 0) {
        affectedCouponIds.add(couponId);
        continue;
      }

      const room = roomsMap.get(b.room_id);
      let addr = room?.address_details || {};
      if (typeof addr === "string") {
        try {
          addr = JSON.parse(addr);
        } catch {
          addr = {};
        }
      }
      const pricing = addr?.pricing || {};
      const brDate = new Date(
        new Date(b.start_time).getTime() - 3 * 60 * 60 * 1000,
      );
      const dow = brDate.getUTCDay();
      const hour = brDate.getUTCHours();
      const commercial = Number(pricing.hourly || 45);
      const basePrice =
        dow === 0 || dow === 6
          ? Number(pricing.weekend || commercial)
          : hour >= 18 || hour < 8
            ? Number(pricing.afterHours || commercial)
            : commercial;

      const rawTotal = Number(b.total_cost || 0);
      const rawAgreed = Number(b.agreed_value_brl || 0);
      const paidBrl = rawTotal >= 10 ? rawTotal : rawAgreed;
      const discountApplied = Math.max(
        0,
        Number((basePrice - paidBrl).toFixed(2)),
      );

      await supabaseAdmin.from("coupon_uses").insert({
        coupon_id: couponId,
        user_id: b.user_id,
        booking_id: b.id,
        discount_applied: discountApplied,
        used_at: b.created_at || new Date().toISOString(),
      });

      affectedCouponIds.add(couponId);
    }

    for (const cid of affectedCouponIds) {
      const { count } = await supabaseAdmin
        .from("coupon_uses")
        .select("id", { count: "exact", head: true })
        .eq("coupon_id", cid);

      if (typeof count === "number") {
        await supabaseAdmin
          .from("coupons")
          .update({ current_uses: count })
          .eq("id", cid);
      }
    }
  } catch (err) {
    console.error("[Checkout] Erro ao sincronizar uso de campanha:", err);
  }
}

async function activateSubscriptionAndCreditWallet(params: {
  userId: string;
  tier: string;
  hours: number;
  priceBrl: number;
  paymentId: string;
  subscriptionId?: string;
  paymentMethod: string;
  packageName?: string;
  nextDueDate?: string;
}) {
  const {
    userId,
    tier,
    hours,
    priceBrl,
    paymentId,
    subscriptionId,
    paymentMethod,
    packageName,
    nextDueDate,
  } = params;
  const normalizedTier = String(tier || "start").toLowerCase().trim();
  const numHours = Math.max(1, Number(hours || 1));
  const numPrice = Number(priceBrl || 0);
  const unitHourlyRate =
    numPrice > 0 ? (numPrice / numHours).toFixed(4) : "0.0000";
  const idempotencyTag = `[Asaas:${paymentId}]`;
  const paidTag = numPrice > 0 ? `[Paid:${numPrice.toFixed(2)}]` : "";
  const rateTag = Number(unitHourlyRate) > 0 ? `[Rate:${unitHourlyRate}]` : "";
  const viaTag = paymentMethod.toUpperCase().includes("PIX")
    ? "[Via:PIX]"
    : "[Via:CARTAO]";

  const { data: existingTx } = await supabaseAdmin
    .from("wallet_transactions")
    .select("id")
    .eq("user_id", userId)
    .ilike("description", `%${idempotencyTag}%`)
    .limit(1);
  if (existingTx && existingTx.length > 0) {
    return { alreadyCredited: true };
  }

  const resolvedAsaasSubId = String(subscriptionId || paymentId);
  const resolvedNextDueDate =
    nextDueDate && /^\d{4}-\d{2}-\d{2}$/.test(nextDueDate)
      ? nextDueDate
      : getNextMonthDateIso();

  await supabaseAdmin
    .from("subscriptions")
    .update({ status: "INACTIVE" })
    .eq("user_id", userId)
    .eq("status", "ACTIVE");

  const { data: existingSub } = await supabaseAdmin
    .from("subscriptions")
    .select("id")
    .eq("asaas_subscription_id", resolvedAsaasSubId)
    .maybeSingle();

  if (existingSub?.id) {
    const { error: subUpdateErr } = await supabaseAdmin
      .from("subscriptions")
      .update({
        user_id: userId,
        tier: normalizedTier,
        hours: numHours,
        status: "ACTIVE",
        next_due_date: resolvedNextDueDate,
      })
      .eq("id", existingSub.id);
    if (subUpdateErr) {
      console.error("[Checkout] Erro ao atualizar assinatura:", subUpdateErr);
    }
  } else {
    const { error: subInsertErr } = await supabaseAdmin
      .from("subscriptions")
      .insert({
        user_id: userId,
        asaas_subscription_id: resolvedAsaasSubId,
        tier: normalizedTier,
        hours: numHours,
        status: "ACTIVE",
        next_due_date: resolvedNextDueDate,
      });
    if (subInsertErr) {
      console.error("[Checkout] Erro ao inserir assinatura:", subInsertErr);
    }
  }

  const expiresAt = new Date(
    Date.now() + 30 * 24 * 60 * 60 * 1000,
  ).toISOString();
  const description = `Assinatura ${packageName || `Fusion Pass (${normalizedTier.toUpperCase()})`} - +${numHours}h ${viaTag} ${paidTag} ${rateTag} ${idempotencyTag}`;

  const { error: walletErr } = await supabaseAdmin
    .from("wallet_transactions")
    .insert({
      user_id: userId,
      amount: numHours,
      type: "package_purchase",
      tier: normalizedTier,
      description,
      expires_at: expiresAt,
    });
  if (walletErr) {
    throw new Error(`Erro ao creditar carteira: ${walletErr.message}`);
  }

  const tierDisplay =
    normalizedTier === "master"
      ? "PREMIUM"
      : normalizedTier === "vip"
        ? "VIP"
        : "BASIC";

  const { error: notifErr } = await supabaseAdmin.from("notifications").insert({
    user_id: userId,
    type: "subscription_active",
    title: "Seu Fusion Pass+ está Ativo!",
    content: `Foram liberadas +${numHours}h (${tierDisplay}) na sua carteira digital.`,
    link: "/dashboard",
    is_read: false,
  });
  if (notifErr) {
    console.error("[Checkout] Erro ao gravar notificação:", notifErr);
  }

  await sendPaymentNotificationEmails({
    userId,
    amountBrl: numPrice,
    creditsAdded: numHours,
    tier: normalizedTier,
    paymentMethod,
    description: `${packageName || "Fusion Pass+"} (${numHours}h/mês)`,
  }).catch((err) =>
    console.error("[Checkout] Erro ao enviar e-mail de pagamento:", err),
  );

  return { alreadyCredited: false };
}

export async function GET(request: Request) {
  try {
    const { apiKey, apiUrl } = getAsaasConfig();
    const { searchParams } = new URL(request.url);
    const checkoutType = searchParams.get("checkoutType");
    const bookingId = searchParams.get("bookingId");
    const paymentId = searchParams.get("paymentId");

    if (checkoutType === "package" && paymentId) {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
      }
      const tier = searchParams.get("tier") || "start";
      const hours = Number(searchParams.get("hours") || 8);
      const price = Number(searchParams.get("price") || 0);
      const packageName = searchParams.get("packageName") || "Fusion Pass+";

      const asaasRes = await fetch(`${apiUrl}/payments/${paymentId}`, {
        headers: {
          access_token: apiKey,
          "User-Agent": "FusionClinic/1.0",
        },
        cache: "no-store",
      });
      if (asaasRes.ok) {
        const paymentData = await asaasRes.json();
        if (
          paymentData.status === "RECEIVED" ||
          paymentData.status === "CONFIRMED"
        ) {
          await activateSubscriptionAndCreditWallet({
            userId: user.id,
            tier,
            hours,
            priceBrl: price || Number(paymentData.value || 0),
            paymentId,
            subscriptionId: paymentData.subscription || undefined,
            paymentMethod: "PIX",
            packageName,
          });
          return NextResponse.json({
            confirmed: true,
            status: "confirmed",
          });
        }
      }
      return NextResponse.json({ confirmed: false, status: "pending" });
    }

    if (!bookingId) {
      return NextResponse.json(
        { error: "bookingId ou paymentId é obrigatório." },
        { status: 400 },
      );
    }

    const { data: booking, error: bErr } = await supabaseAdmin
      .from("bookings")
      .select("id, status, asaas_payment_id")
      .eq("id", bookingId)
      .single();

    if (bErr || !booking) {
      return NextResponse.json(
        { error: "Reserva não encontrada." },
        { status: 404 },
      );
    }

    if (booking.status === "confirmed") {
      return NextResponse.json({ confirmed: true, status: "confirmed" });
    }
    if (
      booking.status === "cancelled" ||
      booking.status === "payment_expired" ||
      booking.status === "payment_failed"
    ) {
      return NextResponse.json({ confirmed: false, status: booking.status });
    }

    if (booking.asaas_payment_id) {
      const asaasRes = await fetch(
        `${apiUrl}/payments/${booking.asaas_payment_id}`,
        {
          headers: {
            access_token: apiKey,
            "User-Agent": "FusionClinic/1.0",
          },
          cache: "no-store",
        },
      );
      if (asaasRes.ok) {
        const paymentData = await asaasRes.json();
        if (
          paymentData.status === "RECEIVED" ||
          paymentData.status === "CONFIRMED"
        ) {
          const { data: samePayBookings } = await supabaseAdmin
            .from("bookings")
            .select("id")
            .eq("asaas_payment_id", booking.asaas_payment_id);

          const confirmedIds = Array.from(
            new Set([
              bookingId,
              ...(samePayBookings || []).map((x: any) => x.id),
            ]),
          );

          await supabaseAdmin
            .from("bookings")
            .update({
              status: "confirmed",
              cancelled_at: null,
              cancelled_by: null,
              cancelled_by_role: null,
              cancellation_origin: null,
              cancellation_reason: null,
            })
            .in("id", confirmedIds);

          await syncCouponUsesForConfirmedBookings(confirmedIds);
          await sendBookingNotificationEmails(bookingId).catch(console.error);
          return NextResponse.json({ confirmed: true, status: "confirmed" });
        }

        if (
          paymentData.status === "OVERDUE" ||
          paymentData.status === "DELETED"
        ) {
          const origin =
            paymentData.status === "OVERDUE"
              ? "asaas_polling_overdue"
              : "asaas_polling_deleted";
          const reason =
            paymentData.status === "OVERDUE"
              ? "Cobrança vencida sem pagamento no Asaas"
              : "Cobrança removida no Asaas antes do pagamento";

          await supabaseAdmin
            .from("bookings")
            .update({
              status: "payment_expired",
              cancelled_at: new Date().toISOString(),
              cancelled_by_role: "system",
              cancellation_origin: origin,
              cancellation_reason: reason,
            })
            .eq("asaas_payment_id", booking.asaas_payment_id)
            .eq("status", "pending_payment");
          return NextResponse.json({
            confirmed: false,
            status: "payment_expired",
          });
        }

        if (paymentData.status === "REFUNDED") {
          await supabaseAdmin
            .from("bookings")
            .update({
              status: "cancelled",
              cancelled_at: new Date().toISOString(),
              cancelled_by_role: "system",
              cancellation_origin: "asaas_refund",
              cancellation_reason: "Pagamento estornado no Asaas",
            })
            .eq("asaas_payment_id", booking.asaas_payment_id);
          return NextResponse.json({
            confirmed: false,
            status: "cancelled",
          });
        }
      }
    }

    return NextResponse.json({ confirmed: false, status: booking.status });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

async function getOrCreateAsaasCustomer(params: {
  apiKey: string;
  apiUrl: string;
  userId: string;
  userEmail: string;
  profile: any;
  fallbackCpf?: string;
  fallbackCep?: string;
}) {
  const {
    apiKey,
    apiUrl,
    userId,
    userEmail,
    profile,
    fallbackCpf,
    fallbackCep,
  } = params;
  const cleanCpf = (fallbackCpf || profile?.cpf || "").replace(/\D/g, "");
  const cleanCep = (fallbackCep || profile?.cep || "").replace(/\D/g, "");

  if (!cleanCpf || (cleanCpf.length !== 11 && cleanCpf.length !== 14)) {
    throw new Error(
      "Informe um CPF válido (11 dígitos) para concluir a operação.",
    );
  }

  let asaasCustomerId = "";
  const searchRes = await fetch(`${apiUrl}/customers?cpfCnpj=${cleanCpf}`, {
    headers: {
      access_token: apiKey,
      "User-Agent": "FusionClinic/1.0",
    },
  });
  if (searchRes.ok) {
    const searchData = await searchRes.json();
    if (searchData.data && searchData.data.length > 0) {
      asaasCustomerId = searchData.data[0].id;
    }
  } else {
    const errJson = await searchRes.json().catch(() => ({}));
    const asaasMsg = errJson?.errors?.[0]?.description || "";
    if (searchRes.status === 401 || asaasMsg.toLowerCase().includes("chave")) {
      throw new Error(
        `Chave Asaas recusada (${apiUrl.includes("sandbox") ? "Ambiente Sandbox" : "Ambiente Produção"}). Verifique no seu .env se ASAAS_API_KEY está entre aspas simples: ASAAS_API_KEY='$aact_...' e reinicie o servidor.`,
      );
    }
  }

  if (!asaasCustomerId) {
    const createCustomerRes = await fetch(`${apiUrl}/customers`, {
      method: "POST",
      headers: {
        access_token: apiKey,
        "Content-Type": "application/json",
        "User-Agent": "FusionClinic/1.0",
      },
      body: JSON.stringify({
        name:
          profile?.full_name || userEmail?.split("@")[0] || "Cliente Fusion",
        email: userEmail || profile?.email,
        cpfCnpj: cleanCpf,
        mobilePhone:
          (profile?.whatsapp || profile?.phone || "").replace(/\D/g, "") ||
          undefined,
      }),
    });
    const customerResult = await createCustomerRes.json();
    if (!createCustomerRes.ok) {
      throw new Error(
        customerResult.errors?.[0]?.description ||
          "Erro ao registar cliente no Asaas.",
      );
    }
    asaasCustomerId = customerResult.id;
  }

  const profileUpdates: Record<string, any> = {};
  if (!profile?.cpf && cleanCpf) profileUpdates.cpf = cleanCpf;
  if (!profile?.cep && cleanCep) profileUpdates.cep = cleanCep;
  if (!profile?.asaas_customer_id && asaasCustomerId) {
    profileUpdates.asaas_customer_id = asaasCustomerId;
  }
  if (Object.keys(profileUpdates).length > 0) {
    await supabaseAdmin
      .from("profiles")
      .update(profileUpdates)
      .eq("id", userId);
  }

  return { asaasCustomerId, cleanCpf, cleanCep };
}

export async function POST(request: Request) {
  try {
    const { apiKey, apiUrl } = getAsaasConfig();
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json(
        { error: "Utilizador não autenticado." },
        { status: 401 },
      );
    }

    const body = await request.json();
    const {
      checkoutType,
      packageId,
      hours,
      packageName,
      price,
      paymentRef,
      bookingIds,
      billingType,
      creditCard,
      cardData,
      customerCpf,
      customerCep,
      couponId,
    } = body;

    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select(
        "full_name, email, cpf, cep, address_number, phone, whatsapp, asaas_customer_id, cc_token, cc_last4, cc_brand",
      )
      .eq("id", user.id)
      .single();

    if (checkoutType === "package" || checkoutType === "subscription") {
      const numHours = Number(hours || 0);
      const numPrice = Number(price || 0);
      const selectedTier = String(packageId || "start").toLowerCase().trim();
      const method = billingType || "PIX";

      if (!selectedTier || numHours <= 0 || numPrice <= 0) {
        return NextResponse.json(
          { error: "Dados do plano Fusion Pass inválidos ou incompletos." },
          { status: 400 },
        );
      }

      const { asaasCustomerId, cleanCpf, cleanCep } =
        await getOrCreateAsaasCustomer({
          apiKey,
          apiUrl,
          userId: user.id,
          userEmail: user.email || profile?.email || "",
          profile,
          fallbackCpf: cardData?.cpf || customerCpf,
          fallbackCep: cardData?.cep || customerCep,
        });

      const todayIso = new Date().toISOString().split("T")[0];
      const externalRef = `sub_${user.id}_${selectedTier}_${numHours}h_${Date.now()}`;

      const subscriptionPayload: Record<string, any> = {
        customer: asaasCustomerId,
        billingType: method,
        value: numPrice,
        nextDueDate: todayIso,
        cycle: "MONTHLY",
        description: `Assinatura ${packageName || "Fusion Pass+"} (${numHours}h/mês)`,
        externalReference: externalRef,
      };

      if (method === "CREDIT_CARD") {
        if (cardData?.useSavedCard && profile?.cc_token) {
          subscriptionPayload.creditCardToken = profile.cc_token;
        } else if (creditCard && cardData) {
          const finalCep = (cardData.cep || cleanCep || "59000000").replace(
            /\D/g,
            "",
          );
          const finalCpf = (cardData.cpf || cleanCpf).replace(/\D/g, "");
          if (!finalCpf) {
            return NextResponse.json(
              { error: "Informe o CPF do titular do cartão." },
              { status: 400 },
            );
          }
          subscriptionPayload.creditCard = creditCard;
          subscriptionPayload.creditCardHolderInfo = {
            name: creditCard.holderName,
            email: profile?.email || user.email,
            cpfCnpj: finalCpf,
            postalCode: finalCep || "59000000",
            addressNumber: profile?.address_number || "100",
            phone:
              (profile?.whatsapp || profile?.phone || "84999999999").replace(
                /\D/g,
                "",
              ) || "84999999999",
          };
          subscriptionPayload.remoteIp =
            request.headers.get("x-forwarded-for") || "127.0.0.1";
        } else {
          return NextResponse.json(
            { error: "Preencha os dados do cartão de crédito para assinar." },
            { status: 400 },
          );
        }
      }

      const subRes = await fetch(`${apiUrl}/subscriptions`, {
        method: "POST",
        headers: {
          access_token: apiKey,
          "Content-Type": "application/json",
          "User-Agent": "FusionClinic/1.0",
        },
        body: JSON.stringify(subscriptionPayload),
      });
      const subResult = await subRes.json();
      if (!subRes.ok) {
        throw new Error(
          subResult.errors?.[0]?.description ||
            "Não foi possível criar a assinatura no Asaas.",
        );
      }

      if (
        method === "CREDIT_CARD" &&
        cardData?.saveCard &&
        subResult.creditCard?.creditCardToken
      ) {
        await supabaseAdmin
          .from("profiles")
          .update({
            cc_token: subResult.creditCard.creditCardToken,
            cc_last4: subResult.creditCard.creditCardNumber,
            cc_brand: subResult.creditCard.creditCardBrand,
          })
          .eq("id", user.id);
      }

      const subPaymentsRes = await fetch(
        `${apiUrl}/subscriptions/${subResult.id}/payments`,
        {
          headers: {
            access_token: apiKey,
            "User-Agent": "FusionClinic/1.0",
          },
          cache: "no-store",
        },
      );
      const subPaymentsData = await subPaymentsRes.json();
      const firstPayment = subPaymentsData?.data?.[0];

      if (firstPayment?.id && !firstPayment.externalReference) {
        try {
          await fetch(`${apiUrl}/payments/${firstPayment.id}`, {
            method: "PUT",
            headers: {
              access_token: apiKey,
              "Content-Type": "application/json",
              "User-Agent": "FusionClinic/1.0",
            },
            body: JSON.stringify({
              externalReference: externalRef,
            }),
          });
        } catch {}
      }

      if (method === "PIX") {
        if (!firstPayment?.id) {
          throw new Error(
            "Assinatura criada, mas a fatura PIX inicial não foi localizada.",
          );
        }
        const pixRes = await fetch(
          `${apiUrl}/payments/${firstPayment.id}/pixQrCode`,
          {
            headers: {
              access_token: apiKey,
              "User-Agent": "FusionClinic/1.0",
            },
          },
        );
        const pixData = await pixRes.json();
        if (!pixRes.ok) {
          throw new Error(
            pixData.errors?.[0]?.description ||
              "Erro ao gerar QR Code PIX da assinatura.",
          );
        }
        return NextResponse.json({
          success: true,
          subscriptionId: subResult.id,
          paymentId: firstPayment.id,
          status: "PENDING",
          pixQrCode: pixData.encodedImage,
          pixCopyPaste: pixData.payload,
        });
      }

      if (method === "CREDIT_CARD") {
        if (firstPayment?.status === "REJECTED") {
          await fetch(`${apiUrl}/subscriptions/${subResult.id}`, {
            method: "DELETE",
            headers: {
              access_token: apiKey,
              "User-Agent": "FusionClinic/1.0",
            },
          });
          return NextResponse.json(
            {
              error:
                "Cartão recusado pelo banco emissor. Verifique os dados ou tente via PIX.",
            },
            { status: 400 },
          );
        }
        const paymentIdForRecord = firstPayment?.id || subResult.id;
        await activateSubscriptionAndCreditWallet({
          userId: user.id,
          tier: selectedTier,
          hours: numHours,
          priceBrl: numPrice,
          paymentId: paymentIdForRecord,
          subscriptionId: subResult.id,
          paymentMethod: "CREDIT_CARD",
          packageName: packageName || "Fusion Pass+",
        });
        return NextResponse.json({
          success: true,
          subscriptionId: subResult.id,
          paymentId: paymentIdForRecord,
          status: "CONFIRMED",
        });
      }

      return NextResponse.json({
        success: true,
        subscriptionId: subResult.id,
        status: subResult.status,
      });
    }

    const targetIds: string[] =
      Array.isArray(bookingIds) && bookingIds.length > 0
        ? bookingIds
        : paymentRef
          ? [paymentRef]
          : [];
    if (targetIds.length === 0 || !price) {
      return NextResponse.json(
        { error: "Dados incompletos para a reserva." },
        { status: 400 },
      );
    }

    const primaryBookingId = targetIds[0];
    const { data: targetBookings, error: bErr } = await supabaseAdmin
      .from("bookings")
      .select("id, room_id, start_time, end_time, status, booking_origin")
      .in("id", targetIds);
    if (bErr || !targetBookings || targetBookings.length === 0) {
      return NextResponse.json(
        { error: "Reserva base não encontrada." },
        { status: 404 },
      );
    }

    const booking = targetBookings[0];

    const { data: room } = await supabaseAdmin
      .from("rooms")
      .select("name, host_id, availability, blocked_dates")
      .eq("id", booking.room_id)
      .single();

    for (const tb of targetBookings) {
      const brParts = getBrazilDatePartsFromIso(tb.start_time);
      if (
        brParts &&
        Array.isArray(room?.blocked_dates) &&
        room.blocked_dates.includes(brParts.dateKey)
      ) {
        await supabaseAdmin.from("bookings").delete().in("id", targetIds);
        return NextResponse.json(
          { error: "Esta data está bloqueada pela clínica." },
          { status: 409 },
        );
      }

      const holidayCheck = isBookingSlotBlockedByHoliday(
        room?.availability,
        tb.start_time,
      );
      if (holidayCheck.blocked) {
        await supabaseAdmin.from("bookings").delete().in("id", targetIds);
        return NextResponse.json(
          {
            error: `Consultório fechado no feriado nacional (${holidayCheck.holidayName}) sem plantão liberado.`,
          },
          { status: 409 },
        );
      }
    }

    const nowMs = Date.now();
    for (const tb of targetBookings) {
      const { data: conflicts } = await supabaseAdmin
        .from("bookings")
        .select("id, status, user_id, created_at, asaas_payment_id")
        .eq("room_id", tb.room_id)
        .not("status", "in", "(cancelled,payment_expired,payment_failed)")
        .lt("start_time", tb.end_time)
        .gt("end_time", tb.start_time);

      const isTaken = (conflicts || []).some((c: any) => {
        if (targetIds.includes(c.id)) return false;
        if (["confirmed", "in_progress", "completed"].includes(c.status || ""))
          return true;
        if (c.status === "pending_payment" || c.status === "pending") {
          if (c.user_id === user.id) return false;
          const lockTime = c.created_at ? new Date(c.created_at).getTime() : 0;
          const maxLockMs = c.asaas_payment_id
            ? 30 * 60 * 1000
            : 6 * 60 * 1000;
          return nowMs - lockTime <= maxLockMs;
        }
        return false;
      });
      if (isTaken) {
        await supabaseAdmin.from("bookings").delete().in("id", targetIds);
        return NextResponse.json(
          {
            error:
              "Este horário acabou de ser reservado por outro profissional.",
          },
          { status: 409 },
        );
      }
    }

    const bookingDateStr = new Date(booking.start_time)
      .toISOString()
      .split("T")[0];
    const { data: activeCohostContract } = await supabaseAdmin
      .from("room_contracts")
      .select("id, specialist_id, cohost_split_pct")
      .eq("room_id", booking.room_id)
      .eq("status", "active")
      .eq("contract_type", "monthly_exclusive")
      .eq("allow_sublease", true)
      .lte("start_date", bookingDateStr)
      .gte("end_date", bookingDateStr)
      .maybeSingle();

    let recipientWalletId: string | null = null;
    if (activeCohostContract?.specialist_id) {
      const { data: cohostProfile } = await supabaseAdmin
        .from("profiles")
        .select("asaas_wallet_id")
        .eq("id", activeCohostContract.specialist_id)
        .single();
      recipientWalletId = cohostProfile?.asaas_wallet_id || null;
    } else if (room?.host_id) {
      const { data: hostProfile } = await supabaseAdmin
        .from("profiles")
        .select("asaas_wallet_id")
        .eq("id", room.host_id)
        .single();
      recipientWalletId = hostProfile?.asaas_wallet_id || null;
    }

    const { asaasCustomerId, cleanCpf, cleanCep } =
      await getOrCreateAsaasCustomer({
        apiKey,
        apiUrl,
        userId: user.id,
        userEmail: user.email || profile?.email || "",
        profile,
        fallbackCpf: cardData?.cpf || customerCpf,
        fallbackCep: cardData?.cep || customerCep,
      });

    const dueDate = new Date().toISOString().split("T")[0];
    const paymentPayload: any = {
      customer: asaasCustomerId,
      billingType: billingType || "PIX",
      value: price,
      dueDate: dueDate,
      description: `Reserva no App - ${room?.name || "Sala"}`,
      externalReference: primaryBookingId,
    };

    if (recipientWalletId) {
      const splitPct = activeCohostContract
        ? Number(activeCohostContract.cohost_split_pct || 80)
        : 80.0;
      paymentPayload.split = [
        { walletId: recipientWalletId, percentualValue: splitPct },
      ];
    }

    if (billingType === "CREDIT_CARD") {
      if (cardData?.useSavedCard && profile?.cc_token) {
        paymentPayload.creditCardToken = profile.cc_token;
      } else if (creditCard && cardData) {
        paymentPayload.creditCard = creditCard;
        let finalCpf = cleanCpf;
        let finalCep = cleanCep;
        if (cardData.isThirdParty) {
          finalCpf = cardData.cpf?.replace(/\D/g, "") || finalCpf;
          finalCep = cardData.cep?.replace(/\D/g, "") || finalCep;
        }
        if (!finalCpf || !finalCep) {
          return NextResponse.json(
            {
              error:
                "CPF ou CEP ausentes. Complete seu perfil ou preencha os dados do titular.",
            },
            { status: 400 },
          );
        }
        paymentPayload.creditCardHolderInfo = {
          name: creditCard.holderName,
          email: profile?.email || user.email,
          cpfCnpj: finalCpf,
          postalCode: finalCep,
          addressNumber: profile?.address_number || "S/N",
          phone:
            (profile?.whatsapp || profile?.phone || "84999999999").replace(
              /\D/g,
              "",
            ) || "84999999999",
        };
        paymentPayload.remoteIp =
          request.headers.get("x-forwarded-for") || "127.0.0.1";
      }
    }

    const createPaymentRes = await fetch(`${apiUrl}/payments`, {
      method: "POST",
      headers: {
        access_token: apiKey,
        "Content-Type": "application/json",
        "User-Agent": "FusionClinic/1.0",
      },
      body: JSON.stringify(paymentPayload),
    });
    const paymentResult = await createPaymentRes.json();
    if (!createPaymentRes.ok) {
      throw new Error(
        paymentResult.errors?.[0]?.description || "Erro ao gerar cobrança.",
      );
    }

    const unitBrlCost = Number((Number(price) / targetIds.length).toFixed(2));
    await supabaseAdmin
      .from("bookings")
      .update({
        asaas_payment_id: paymentResult.id,
        agreed_value_brl: unitBrlCost,
      })
      .in("id", targetIds);

    if (couponId) {
      const idsWithoutCampaignTag = targetBookings
        .filter(
          (tb: any) => !String(tb.booking_origin || "").startsWith("campaign_"),
        )
        .map((tb: any) => tb.id);
      if (idsWithoutCampaignTag.length > 0) {
        await supabaseAdmin
          .from("bookings")
          .update({ booking_origin: `coupon_${couponId}` })
          .in("id", idsWithoutCampaignTag);
      }
    }

    if (billingType === "PIX") {
      const pixRes = await fetch(
        `${apiUrl}/payments/${paymentResult.id}/pixQrCode`,
        {
          headers: {
            access_token: apiKey,
            "User-Agent": "FusionClinic/1.0",
          },
        },
      );
      const pixData = await pixRes.json();
      if (!pixRes.ok) throw new Error("Erro ao buscar QR Code PIX.");
      return NextResponse.json({
        success: true,
        paymentId: paymentResult.id,
        pixQrCode: pixData.encodedImage,
        pixCopyPaste: pixData.payload,
      });
    }

    if (billingType === "CREDIT_CARD") {
      if (paymentResult.status === "REJECTED") {
        await supabaseAdmin
          .from("bookings")
          .update({
            status: "payment_failed",
            cancelled_at: new Date().toISOString(),
            cancelled_by_role: "system",
            cancellation_origin: "asaas_card_rejected",
            cancellation_reason: "Cartão de crédito recusado pelo banco emissor",
          })
          .in("id", targetIds);
        return NextResponse.json(
          {
            error:
              "Cartão recusado pelo banco emissor. Verifique os dados ou o limite.",
          },
          { status: 400 },
        );
      }
      if (cardData?.saveCard && paymentResult.creditCard?.creditCardToken) {
        await supabaseAdmin
          .from("profiles")
          .update({
            cc_token: paymentResult.creditCard.creditCardToken,
            cc_last4: paymentResult.creditCard.creditCardNumber,
            cc_brand: paymentResult.creditCard.creditCardBrand,
          })
          .eq("id", user.id);
      }
      if (
        paymentResult.status === "CONFIRMED" ||
        paymentResult.status === "RECEIVED"
      ) {
        await supabaseAdmin
          .from("bookings")
          .update({
            status: "confirmed",
            cancelled_at: null,
            cancelled_by: null,
            cancelled_by_role: null,
            cancellation_origin: null,
            cancellation_reason: null,
          })
          .in("id", targetIds);

        await syncCouponUsesForConfirmedBookings(targetIds);
        await sendBookingNotificationEmails(primaryBookingId).catch(
          console.error,
        );
        return NextResponse.json({
          success: true,
          paymentId: paymentResult.id,
          status: "CONFIRMED",
        });
      }
      if (paymentResult.status === "PENDING") {
        return NextResponse.json({
          success: true,
          paymentId: paymentResult.id,
          status: "PENDING",
        });
      }
    }

    return NextResponse.json({
      success: true,
      paymentId: paymentResult.id,
      status: paymentResult.status,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error.message || "Erro no checkout." },
      { status: 500 },
    );
  }
}