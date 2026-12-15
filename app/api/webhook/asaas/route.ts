import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  sendBookingNotificationEmails,
  sendPaymentNotificationEmails,
} from "@/app/actions/send-email";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
  auth: { persistSession: false },
});

function getAsaasConfig() {
  const rawKey =
    process.env.ASAAS_API_KEY ||
    process.env.ASAAS_ACCESS_TOKEN ||
    process.env.ASAAS_TOKEN ||
    "";
  let apiKey = rawKey.trim().replace(/^["']|["']$/g, "");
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

function normalizeTier(raw?: string | null): string {
  const t = String(raw || "start")
    .toLowerCase()
    .trim();
  if (t.includes("master") || t.includes("premium")) return "master";
  if (t.includes("vip")) return "vip";
  return "start";
}

function parseSubExternalReference(ref?: string | null): {
  userId: string;
  tier: string;
  hours: number;
} {
  const cleanRef = String(ref || "").trim();
  if (!cleanRef.startsWith("sub_")) {
    return { userId: "", tier: "start", hours: 0 };
  }
  const parts = cleanRef.split("_");
  if (parts.length < 4) {
    return { userId: "", tier: "start", hours: 0 };
  }
  return {
    userId: parts[1] || "",
    tier: normalizeTier(parts[2]),
    hours: Number(parts[3].replace(/\D/g, "")) || 0,
  };
}

function parseTierAndHoursFromDescription(desc?: string | null): {
  tier: string;
  hours: number;
} {
  const text = String(desc || "");
  const hoursMatch = text.match(/(\d+)\s*h/i);
  const hours = hoursMatch ? Number(hoursMatch[1]) : 0;
  let tier = "start";
  if (/premium|master/i.test(text)) tier = "master";
  else if (/vip/i.test(text)) tier = "vip";
  return { tier, hours };
}

async function fetchAsaasJson(path: string) {
  const { apiKey, apiUrl } = getAsaasConfig();
  if (!apiKey) return null;
  try {
    const res = await fetch(`${apiUrl}${path}`, {
      headers: {
        access_token: apiKey,
        "User-Agent": "FusionClinic/1.0",
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.error(`[Asaas Webhook] Erro ao consultar ${path}:`, err);
    return null;
  }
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
    console.error("[Asaas Webhook] Erro ao sincronizar uso de campanha:", err);
  }
}

export async function POST(request: Request) {
  try {
    const asaasToken = request.headers.get("asaas-access-token");
    const configuredSecret =
      process.env.ASAAS_WEBHOOK_SECRET || process.env.ASAAS_WEBHOOK_TOKEN;
    if (configuredSecret && asaasToken !== configuredSecret) {
      console.error("[Asaas Webhook] Token de webhook inválido ou ausente.");
      return NextResponse.json(
        { error: "Acesso não autorizado." },
        { status: 401 },
      );
    }

    const payload = await request.json();
    const { event, payment } = payload;
    if (!payment || !payment.id) {
      return NextResponse.json(
        { error: "Payload inválido: objeto payment ausente." },
        { status: 400 },
      );
    }

    const paymentId = String(payment.id);
    const externalRef = String(payment.externalReference || "");
    const paymentDesc = String(payment.description || "");
    const isSubscriptionPayment =
      Boolean(payment.subscription) ||
      externalRef.startsWith("sub_") ||
      /fusion\s*pass|assinatura/i.test(paymentDesc);

    console.log(
      `[Asaas Webhook] Evento: ${event} | Pagamento: ${paymentId} | Tipo: ${isSubscriptionPayment ? "Assinatura" : "Reserva"}`,
    );

    if (event === "PAYMENT_RECEIVED" || event === "PAYMENT_CONFIRMED") {
      if (isSubscriptionPayment) {
        const idempotencyKey = `asaas_pay_${paymentId}`;
        const idempotencyTag = `[Asaas:${paymentId}]`;
        const { data: existingTx } = await supabaseAdmin
          .from("wallet_transactions")
          .select("id")
          .or(
            `idempotency_key.eq.${idempotencyKey},description.ilike.%${idempotencyTag}%`,
          )
          .limit(1);

        if (existingTx && existingTx.length > 0) {
          console.log(
            `[Asaas Webhook] Fatura de assinatura ${paymentId} já creditada anteriormente. Ignorando duplicidade.`,
          );
          return NextResponse.json({
            success: true,
            status: "already_credited",
          });
        }

        let { userId, tier, hours } = parseSubExternalReference(externalRef);
        let subscriptionDescription = paymentDesc;
        let nextDueDateFromAsaas: string | null = null;

        if ((!userId || hours <= 0) && payment.subscription) {
          const asaasSub = await fetchAsaasJson(
            `/subscriptions/${payment.subscription}`,
          );
          if (asaasSub) {
            if (asaasSub.description) {
              subscriptionDescription = String(asaasSub.description);
            }
            if (
              asaasSub.nextDueDate &&
              /^\d{4}-\d{2}-\d{2}$/.test(String(asaasSub.nextDueDate))
            ) {
              nextDueDateFromAsaas = String(asaasSub.nextDueDate);
            }
            const parsedFromSub = parseSubExternalReference(
              asaasSub.externalReference,
            );
            if (!userId && parsedFromSub.userId) userId = parsedFromSub.userId;
            if (parsedFromSub.hours > 0) {
              tier = parsedFromSub.tier;
              hours = parsedFromSub.hours;
            }
          }
        }

        if ((!userId || hours <= 0) && payment.subscription) {
          const { data: subRecord } = await supabaseAdmin
            .from("subscriptions")
            .select("user_id, tier, hours")
            .eq("asaas_subscription_id", payment.subscription)
            .maybeSingle();
          if (subRecord) {
            if (!userId) userId = subRecord.user_id;
            if (hours <= 0) {
              tier = normalizeTier(subRecord.tier);
              hours = Number(subRecord.hours || 0);
            }
          }
        }

        if (!userId && payment.customer) {
          const { data: profByAsaasId } = await supabaseAdmin
            .from("profiles")
            .select("id")
            .eq("asaas_customer_id", String(payment.customer))
            .maybeSingle();
          if (profByAsaasId?.id) {
            userId = profByAsaasId.id;
          }
        }

        if (!userId && payment.customer) {
          const asaasCustomer = await fetchAsaasJson(
            `/customers/${payment.customer}`,
          );
          if (asaasCustomer) {
            const customerEmail = String(asaasCustomer.email || "").trim();
            const customerCpf = String(asaasCustomer.cpfCnpj || "").replace(
              /\D/g,
              "",
            );

            if (customerCpf) {
              const { data: profByCpf } = await supabaseAdmin
                .from("profiles")
                .select("id")
                .eq("cpf", customerCpf)
                .maybeSingle();
              if (profByCpf?.id) userId = profByCpf.id;
            }

            if (!userId && customerEmail) {
              const { data: profByEmail } = await supabaseAdmin
                .from("profiles")
                .select("id")
                .ilike("email", customerEmail)
                .maybeSingle();
              if (profByEmail?.id) userId = profByEmail.id;
            }
          }
        }

        if (hours <= 0 && subscriptionDescription) {
          const parsedDesc = parseTierAndHoursFromDescription(
            subscriptionDescription,
          );
          if (parsedDesc.hours > 0) {
            hours = parsedDesc.hours;
            tier = parsedDesc.tier;
          }
        }

        if (!userId || hours <= 0) {
          console.error(
            `[Asaas Webhook] Assinatura sem identificação completa | paymentId=${paymentId} | subscription=${payment.subscription || "none"} | externalRef=${externalRef || "none"}`,
          );
          return NextResponse.json(
            {
              error:
                "Assinatura sem referência de usuário ou horas identificada.",
            },
            { status: 422 },
          );
        }

        const priceBrl = Number(payment.value || 0);
        const unitHourlyRate =
          hours > 0 && priceBrl > 0 ? (priceBrl / hours).toFixed(4) : "0.0000";
        const paidTag = priceBrl > 0 ? `[Paid:${priceBrl.toFixed(2)}]` : "";
        const rateTag =
          Number(unitHourlyRate) > 0 ? `[Rate:${unitHourlyRate}]` : "";
        const viaTag =
          String(payment.billingType || "").toUpperCase() === "PIX"
            ? "[Via:PIX]"
            : "[Via:CARTAO]";

        const expiresAt = new Date(
          Date.now() + 30 * 24 * 60 * 60 * 1000,
        ).toISOString();
        const { error: walletErr } = await supabaseAdmin
          .from("wallet_transactions")
          .insert({
            user_id: userId,
            amount: hours,
            type: "package_purchase",
            tier,
            description: `Assinatura Fusion Pass (${tier.toUpperCase()}) - +${hours}h ${viaTag} ${paidTag} ${rateTag} ${idempotencyTag}`,
            expires_at: expiresAt,
            idempotency_key: idempotencyKey,
          });
        if (walletErr) {
          if (walletErr.code === "23505") {
            console.log(
              `[Asaas Webhook] Fatura de assinatura ${paymentId} já creditada (idempotency_key). Ignorando duplicidade.`,
            );
            return NextResponse.json({
              success: true,
              status: "already_credited",
            });
          }
          console.error(
            "[Asaas Webhook] Erro ao inserir créditos da assinatura:",
            walletErr,
          );
          throw walletErr;
        }

        const resolvedAsaasSubId = String(payment.subscription || paymentId);
        const resolvedNextDueDate =
          nextDueDateFromAsaas || getNextMonthDateIso();

        await supabaseAdmin
          .from("subscriptions")
          .update({ status: "INACTIVE" })
          .eq("user_id", userId)
          .eq("status", "ACTIVE")
          .neq("asaas_subscription_id", resolvedAsaasSubId);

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
              tier,
              hours,
              status: "ACTIVE",
              next_due_date: resolvedNextDueDate,
            })
            .eq("id", existingSub.id);
          if (subUpdateErr) {
            console.error(
              "[Asaas Webhook] Erro ao atualizar assinatura:",
              subUpdateErr,
            );
          }
        } else {
          const { error: subInsertErr } = await supabaseAdmin
            .from("subscriptions")
            .insert({
              user_id: userId,
              asaas_subscription_id: resolvedAsaasSubId,
              tier,
              hours,
              status: "ACTIVE",
              next_due_date: resolvedNextDueDate,
            });
          if (subInsertErr && subInsertErr.code !== "23505") {
            console.error(
              "[Asaas Webhook] Erro ao inserir assinatura:",
              subInsertErr,
            );
          }
        }

        const tierDisplay =
          tier === "master" ? "PREMIUM" : tier === "vip" ? "VIP" : "BASIC";

        const { error: notifErr } = await supabaseAdmin
          .from("notifications")
          .insert({
            user_id: userId,
            type: "subscription_active",
            title: "Créditos do Fusion Pass+ Liberados!",
            content: `Seu pagamento foi confirmado e adicionamos +${hours}h (${tierDisplay}) na sua carteira.`,
            link: "/dashboard",
            is_read: false,
          });
        if (notifErr) {
          console.error(
            "[Asaas Webhook] Erro ao gravar notificação de assinatura:",
            notifErr,
          );
        }

        await sendPaymentNotificationEmails({
          userId,
          amountBrl: priceBrl,
          creditsAdded: hours,
          tier,
          paymentMethod: payment.billingType || "Assinatura Asaas",
          description: `Assinatura Fusion Pass+ (${hours}h - ${tierDisplay})`,
        }).catch((err) =>
          console.error("[Asaas Webhook] Erro ao enviar e-mail:", err),
        );

        console.log(
          `[Asaas Webhook] +${hours}h (${tier}) creditadas com sucesso para o usuário ${userId}.`,
        );
        return NextResponse.json({
          success: true,
          message: "Assinatura processada e horas creditadas com sucesso.",
        });
      }

      let bookingId = externalRef || null;
      if (!bookingId) {
        const { data: existingBooking } = await supabaseAdmin
          .from("bookings")
          .select("id, status")
          .eq("asaas_payment_id", paymentId)
          .maybeSingle();
        if (existingBooking) {
          bookingId = existingBooking.id;
        }
      }

      if (bookingId) {
        const { data: beforeBooking } = await supabaseAdmin
          .from("bookings")
          .select("id, status")
          .eq("id", bookingId)
          .maybeSingle();
        const wasAlreadyConfirmed = beforeBooking?.status === "confirmed";

        const { data: updatedBooking, error: updateError } = await supabaseAdmin
          .from("bookings")
          .update({
            status: "confirmed",
            asaas_payment_id: paymentId,
            cancelled_at: null,
            cancelled_by: null,
            cancelled_by_role: null,
            cancellation_origin: null,
            cancellation_reason: null,
          })
          .eq("id", bookingId)
          .select("id, user_id, room_id, start_time, end_time, status")
          .single();
        if (updateError) {
          console.error(
            "[Asaas Webhook] Erro ao confirmar reserva no banco:",
            updateError,
          );
          throw updateError;
        }

        const { data: samePayBookings } = await supabaseAdmin
          .from("bookings")
          .select("id")
          .eq("asaas_payment_id", paymentId);

        const allConfirmedIds = Array.from(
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
          .in("id", allConfirmedIds);

        await syncCouponUsesForConfirmedBookings(allConfirmedIds);

        if (!wasAlreadyConfirmed) {
          if (updatedBooking?.user_id) {
            const { error: bookingNotifErr } = await supabaseAdmin
              .from("notifications")
              .insert({
                user_id: updatedBooking.user_id,
                type: "booking_confirmed",
                title: "Reserva Confirmada!",
                content:
                  "Seu pagamento foi confirmado. Seu horário já está garantido.",
                link: "/dashboard",
                is_read: false,
              });
            if (bookingNotifErr) {
              console.error(
                "[Asaas Webhook] Erro ao gravar notificação de reserva:",
                bookingNotifErr,
              );
            }
          }

          let hostId: string | undefined = undefined;
          let roomName = "Consultório Fusion";
          if (updatedBooking?.room_id) {
            const { data: roomInfo } = await supabaseAdmin
              .from("rooms")
              .select("name, host_id")
              .eq("id", updatedBooking.room_id)
              .maybeSingle();
            if (roomInfo) {
              hostId = roomInfo.host_id;
              roomName = roomInfo.name || roomName;
            }
          }

          await Promise.allSettled([
            sendBookingNotificationEmails(bookingId),
            updatedBooking?.user_id
              ? sendPaymentNotificationEmails({
                  userId: updatedBooking.user_id,
                  amountBrl: Number(payment.value || 0),
                  paymentMethod: payment.billingType || "PIX / Cartão",
                  description: `Reserva de Sala: ${roomName}`,
                  hostId,
                })
              : Promise.resolve(),
          ]);
        }

        return NextResponse.json({
          success: true,
          message: "Reserva confirmada com sucesso.",
        });
      }
    }

    if (event === "PAYMENT_OVERDUE" || event === "PAYMENT_DELETED") {
      if (!isSubscriptionPayment) {
        const origin =
          event === "PAYMENT_OVERDUE" ? "asaas_overdue" : "asaas_deleted";
        const reason =
          event === "PAYMENT_OVERDUE"
            ? "Cobrança vencida sem pagamento no Asaas (PAYMENT_OVERDUE)"
            : "Cobrança removida no Asaas antes do pagamento (PAYMENT_DELETED)";

        await supabaseAdmin
          .from("bookings")
          .update({
            status: "payment_expired",
            cancelled_at: new Date().toISOString(),
            cancelled_by_role: "system",
            cancellation_origin: origin,
            cancellation_reason: reason,
          })
          .eq("asaas_payment_id", paymentId)
          .eq("status", "pending_payment");
        console.log(
          `[Asaas Webhook] Pagamento de reserva ${paymentId} não efetuado (${event}). Marcado como payment_expired.`,
        );
      }
    }

    if (event === "PAYMENT_REFUNDED") {
      if (!isSubscriptionPayment) {
        await supabaseAdmin
          .from("bookings")
          .update({
            status: "cancelled",
            cancelled_at: new Date().toISOString(),
            cancelled_by_role: "system",
            cancellation_origin: "asaas_refund",
            cancellation_reason:
              "Pagamento estornado no Asaas (PAYMENT_REFUNDED)",
          })
          .eq("asaas_payment_id", paymentId);
        console.log(
          `[Asaas Webhook] Pagamento de reserva ${paymentId} estornado. Marcado como cancelled.`,
        );
      }
    }

    return NextResponse.json({ received: true });
  } catch (error: any) {
    console.error("[Asaas Webhook] Erro crítico no processamento:", error);
    return NextResponse.json(
      { error: error.message || "Erro interno no servidor." },
      { status: 500 },
    );
  }
}