"use client";

import { useState, useEffect, useRef } from "react";
import { createClient } from "@/utils/supabase/client";
import {
  Calendar as CalendarIcon,
  Clock,
  MapPin,
  Search,
  CheckCircle2,
  User,
  Loader2,
  AlertCircle,
  XCircle,
  FileText,
  Sparkles,
  ExternalLink,
  Wallet,
  Info,
  LogIn,
  LogOut,
  Activity,
  AlertTriangle,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  format,
  isToday,
  isBefore,
  startOfToday,
  isTomorrow,
  parseISO,
} from "date-fns";
import { ptBR } from "date-fns/locale";

const GATEWAY_FEE_RATE = 0.04;
const INACTIVE_STATUSES = ["cancelled", "payment_expired", "payment_failed"];

interface BookingUI {
  id: string;
  doctorName: string;
  specialty: string;
  roomName: string;
  date: string;
  time: string;
  createdAt: string;
  checkinTime: string | null;
  checkoutTime: string | null;
  cancelledAt: string | null;
  cancelledByRole: string | null;
  cancelledByName: string | null;
  cancellationOrigin: string | null;
  cancellationReason: string | null;
  status: string;
  rawStatus: string;
  type: "hoje" | "proximos" | "historico";
  isContract: boolean;
  pricingLabel: string;
  grossValueBrl: number;
  gatewayFeeBrl: number;
  netAfterGatewayBrl: number;
  hostPayoutBrl: number;
  cohostName: string | null;
  cohostSplitPct: number;
  cohostPayoutBrl: number;
  contractPdfUrl: string | null;
  notes: string | null;
}

function normalizeTier(tier?: string | null): "start" | "vip" | "master" {
  const t = (tier || "start").toLowerCase().trim();
  if (t.includes("master") || t.includes("premium")) return "master";
  if (t.includes("vip")) return "vip";
  return "start";
}

function formatTierLabel(tier: "start" | "vip" | "master"): string {
  if (tier === "master") return "Master";
  if (tier === "vip") return "VIP";
  return "Basic";
}

function formatSafeDateTime(
  iso?: string | null,
  pattern = "dd/MM/yyyy 'às' HH:mm",
): string {
  if (!iso) return "—";
  try {
    return format(parseISO(iso), pattern, { locale: ptBR });
  } catch {
    return "—";
  }
}

function formatCancellationActor(
  role?: string | null,
  name?: string | null,
): string {
  const cleanName = name?.trim() || "";
  if (role === "admin") return cleanName ? `Admin (${cleanName})` : "Admin";
  if (role === "specialist")
    return cleanName ? `Profissional (${cleanName})` : "Próprio usuário";
  if (role === "host")
    return cleanName ? `Anfitrião (${cleanName})` : "Anfitrião";
  if (role === "system") return "Sistema (Automático)";
  return cleanName || "Não registrado";
}

function formatCancellationOrigin(origin?: string | null): string {
  switch (origin) {
    case "admin_panel":
      return "Painel Admin";
    case "specialist_app":
      return "App do Profissional";
    case "host_panel":
      return "Painel do Anfitrião";
    case "asaas_overdue":
    case "asaas_polling_overdue":
      return "Asaas (Cobrança vencida)";
    case "asaas_deleted":
    case "asaas_polling_deleted":
      return "Asaas (Cobrança removida)";
    case "asaas_refund":
      return "Asaas (Estorno)";
    case "asaas_card_rejected":
      return "Asaas (Cartão recusado)";
    case "auto_pix_30m_expired":
      return "Expiração automática PIX (30 min)";
    case "auto_lock_6m_expired":
      return "Pré-reserva expirada (6 min)";
    case "auto_lock_replaced":
      return "Pré-reserva substituída";
    case "totem_pix_expired":
      return "Totem (PIX expirado 5 min)";
    case "totem_pix_replaced":
      return "Totem (PIX substituído)";
    case "totem_pix_error":
      return "Totem (Falha ao gerar PIX)";
    case "totem_polling_overdue":
      return "Totem (Cobrança vencida)";
    case "system_auto_unknown":
      return "Sistema automático";
    default:
      return origin || "Não informada";
  }
}

function extractRoomModalitiesHourlyRate(
  modalities: any,
  addressDetails?: any,
): number | null {
  try {
    if (modalities) {
      const parsed =
        typeof modalities === "string" ? JSON.parse(modalities) : modalities;
      const candidates = [
        parsed?.hourly?.price,
        parsed?.hourlyPrice,
        parsed?.price_per_hour,
        parsed?.pricePerHour,
        parsed?.price,
      ];
      for (const c of candidates) {
        const val = Number(c);
        if (!isNaN(val) && val > 0 && val <= 250) return val;
      }
    }
    if (addressDetails) {
      const addr =
        typeof addressDetails === "string"
          ? JSON.parse(addressDetails)
          : addressDetails;
      const addrPrice = Number(addr?.pricing?.hourly);
      if (!isNaN(addrPrice) && addrPrice > 0 && addrPrice <= 250) {
        return addrPrice;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function calculateSlotUnits(startIso: string, endIso: string): number {
  const diffMinutes =
    (new Date(endIso).getTime() - new Date(startIso).getTime()) / (1000 * 60);
  if (diffMinutes <= 0) return 1;
  if (diffMinutes >= 45 && diffMinutes <= 65) return 1;
  return Math.max(1, Math.round(diffMinutes / 55));
}

export function HostBookingsTab() {
  const [supabase] = useState(() => createClient());
  const [loading, setLoading] = useState(true);
  const [bookings, setBookings] = useState<BookingUI[]>([]);
  const [filter, setFilter] = useState<"hoje" | "proximos" | "historico">(
    "hoje",
  );
  const [originFilter, setOriginFilter] = useState<
    "all" | "marketplace" | "contract"
  >("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedNoteBooking, setSelectedNoteBooking] =
    useState<BookingUI | null>(null);

  const fetchHostBookingsRef = useRef<() => Promise<void>>(async () => {});

  const fetchHostBookings = async () => {
    setLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;

      const { data: myRooms, error: roomsErr } = await supabase
        .from("rooms")
        .select("id, name, tier, category_id, modalities, address_details")
        .eq("host_id", user.id);

      if (roomsErr) throw roomsErr;
      if (!myRooms || myRooms.length === 0) {
        setBookings([]);
        return;
      }

      const roomIds = myRooms.map((r) => r.id);
      const roomsMap = new Map<string, any>(myRooms.map((r: any) => [r.id, r]));

      const { data: myBookings, error: bookingsErr } = await supabase
        .from("bookings")
        .select("*")
        .in("room_id", roomIds)
        .order("start_time", { ascending: true });

      if (bookingsErr) throw bookingsErr;
      if (!myBookings || myBookings.length === 0) {
        setBookings([]);
        return;
      }

      const profileIdsToFetch = [
        ...new Set(
          [
            ...myBookings.map((b: any) => b.user_id),
            ...myBookings.map((b: any) => b.cancelled_by),
          ].filter(Boolean),
        ),
      ];
      const guestUserIds = [
        ...new Set(myBookings.map((b: any) => b.user_id).filter(Boolean)),
      ];
      const bookingIds = myBookings.map((b: any) => b.id).filter(Boolean);

      const [
        profilesRes,
        contractsRes,
        packagesRes,
        walletRes,
        subsRes,
        categoriesRes,
        couponsRes,
      ] = await Promise.all([
        profileIdsToFetch.length > 0
          ? supabase
              .from("profiles")
              .select("id, full_name, specialty")
              .in("id", profileIdsToFetch)
          : Promise.resolve({ data: [] as any[] }),
        supabase.from("room_contracts").select("*").in("room_id", roomIds),
        supabase.from("packages").select("id, tier, hours, price, active"),
        guestUserIds.length > 0
          ? supabase
              .from("wallet_transactions")
              .select(
                "id, user_id, amount, type, description, tier, created_at, expires_at",
              )
              .in("user_id", guestUserIds)
              .order("created_at", { ascending: true })
          : Promise.resolve({ data: [] as any[] }),
        guestUserIds.length > 0
          ? supabase
              .from("subscriptions")
              .select("id, user_id, tier, hours, status, created_at")
              .in("user_id", guestUserIds)
          : Promise.resolve({ data: [] as any[] }),
        supabase
          .from("room_categories")
          .select("id, name, credit_cost_per_hour, upgrade_fee_per_hour"),
        bookingIds.length > 0
          ? supabase
              .from("coupon_uses")
              .select("booking_id, discount_applied")
              .in("booking_id", bookingIds)
          : Promise.resolve({ data: [] as any[] }),
      ]);

      const profilesMap = new Map<string, any>(
        (profilesRes.data || []).map((p: any) => [p.id, p]),
      );
      const contractsData = contractsRes.data || [];
      const contractsById = new Map<string, any>(
        contractsData.map((c: any) => [c.id, c]),
      );

      const activeCohostByRoomId = new Map<string, any>();
      contractsData.forEach((c: any) => {
        if (
          c.status === "active" &&
          c.contract_type === "monthly_exclusive" &&
          c.allow_sublease
        ) {
          activeCohostByRoomId.set(c.room_id, c);
        }
      });

      const packageRateMap: Record<
        "start" | "vip" | "master",
        Map<number, number>
      > = {
        start: new Map<number, number>(),
        vip: new Map<number, number>(),
        master: new Map<number, number>(),
      };

      (packagesRes.data || []).forEach((pkg: any) => {
        const t = normalizeTier(pkg.tier);
        const h = Math.max(1, Number(pkg.hours) || 1);
        const rawPrice = Number(pkg.price) || 0;
        if (rawPrice <= 0) return;

        const hourlyRate = h > 1 && rawPrice > 120 ? rawPrice / h : rawPrice;
        packageRateMap[t].set(h, hourlyRate);
      });

      const categoriesMap = new Map<string, any>(
        (categoriesRes.data || []).map((c: any) => [c.id, c]),
      );

      const couponDiscountMap = new Map<string, number>();
      (couponsRes.data || []).forEach((cu: any) => {
        if (cu.booking_id) {
          couponDiscountMap.set(
            cu.booking_id,
            (couponDiscountMap.get(cu.booking_id) || 0) +
              Number(cu.discount_applied || 0),
          );
        }
      });

      const userWalletMap = new Map<string, any[]>();
      (walletRes.data || []).forEach((tx: any) => {
        const list = userWalletMap.get(tx.user_id) || [];
        list.push(tx);
        userWalletMap.set(tx.user_id, list);
      });

      const userSubsMap = new Map<string, any[]>();
      (subsRes.data || []).forEach((sub: any) => {
        const list = userSubsMap.get(sub.user_id) || [];
        list.push(sub);
        userSubsMap.set(sub.user_id, list);
      });

      const getRateFromPackageTable = (
        tier: "start" | "vip" | "master",
        targetHours?: number | null,
      ): { rate: number | null; matchedHours: number | null } => {
        const tierPackages = packageRateMap[tier];
        if (!tierPackages || tierPackages.size === 0) {
          return { rate: null, matchedHours: null };
        }

        if (targetHours && tierPackages.has(targetHours)) {
          return {
            rate: tierPackages.get(targetHours)!,
            matchedHours: targetHours,
          };
        }

        if (targetHours && targetHours > 0) {
          let closestHours: number | null = null;
          let minDiff = Infinity;
          for (const [h] of tierPackages.entries()) {
            const diff = Math.abs(h - targetHours);
            if (diff < minDiff) {
              minDiff = diff;
              closestHours = h;
            }
          }
          if (closestHours !== null && minDiff <= 4) {
            return {
              rate: tierPackages.get(closestHours)!,
              matchedHours: closestHours,
            };
          }
        }

        if (tierPackages.has(1)) {
          return { rate: tierPackages.get(1)!, matchedHours: 1 };
        }
        const sortedHours = Array.from(tierPackages.keys()).sort(
          (a, b) => a - b,
        );
        const firstH = sortedHours[0];
        return { rate: tierPackages.get(firstH)!, matchedHours: firstH };
      };

      const formattedBookings: BookingUI[] = myBookings.map((b: any) => {
        const room = roomsMap.get(b.room_id);
        const roomTier = normalizeTier(room?.tier);
        const profile = profilesMap.get(b.user_id);
        const cancellerProfile = b.cancelled_by
          ? profilesMap.get(b.cancelled_by)
          : null;

        const startDate = new Date(b.start_time);
        const endDate = new Date(b.end_time);
        const slotUnits = calculateSlotUnits(b.start_time, b.end_time);

        const auditFields = {
          createdAt: b.created_at || b.start_time,
          checkinTime: b.checkin_time || null,
          checkoutTime: b.checkout_time || null,
          cancelledAt: b.cancelled_at || null,
          cancelledByRole: b.cancelled_by_role || null,
          cancelledByName: cancellerProfile?.full_name || null,
          cancellationOrigin: b.cancellation_origin || null,
          cancellationReason: b.cancellation_reason || null,
        };

        const hasCustomAgreed =
          b.agreed_value_brl !== null &&
          b.agreed_value_brl !== undefined &&
          String(b.agreed_value_brl).trim() !== "" &&
          !isNaN(Number(b.agreed_value_brl)) &&
          Number(b.agreed_value_brl) >= 0;

        const customAgreedVal = hasCustomAgreed
          ? Number(b.agreed_value_brl)
          : null;

        const bookingNotes = b.notes || b.admin_notes || null;

        let type: "hoje" | "proximos" | "historico" = "proximos";
        if (b.status === "in_progress") {
          type = "hoje";
        } else if (
          INACTIVE_STATUSES.includes(b.status) ||
          b.status === "completed" ||
          b.status === "no_show" ||
          isBefore(startDate, startOfToday())
        ) {
          type = "historico";
        } else if (isToday(startDate)) {
          type = "hoje";
        }

        let dateStr = format(startDate, "dd MMM", { locale: ptBR });
        if (isToday(startDate)) dateStr = `Hoje, ${dateStr}`;
        else if (isTomorrow(startDate)) dateStr = `Amanhã, ${dateStr}`;

        let statusStr = b.status;
        if (b.status === "confirmed") statusStr = "Confirmado";
        else if (b.status === "in_progress") statusStr = "Em andamento";
        else if (b.status === "pending_payment")
          statusStr = "Pagamento pendente";
        else if (b.status === "payment_expired")
          statusStr = "Pagamento não efetuado";
        else if (b.status === "payment_failed")
          statusStr = "Pagamento recusado";
        else if (b.status === "completed") statusStr = "Concluído";
        else if (b.status === "cancelled") statusStr = "Cancelado";
        else if (b.status === "no_show") statusStr = "Não compareceu";

        const linkedContract = b.contract_id
          ? contractsById.get(b.contract_id)
          : null;
        const isContractBooking = Boolean(
          b.contract_id ||
          (b.booking_origin && String(b.booking_origin).startsWith("contract")),
        );

        if (isContractBooking) {
          const sessionVal =
            customAgreedVal !== null
              ? customAgreedVal
              : Number(linkedContract?.session_value || 0);
          const gatewayFee = sessionVal * GATEWAY_FEE_RATE;
          const netAfterGateway = Math.max(0, sessionVal - gatewayFee);
          const feePct = Number(linkedContract?.platform_fee_pct ?? 20) / 100;
          const hostPayout = Math.max(0, netAfterGateway * (1 - feePct));

          const cType = linkedContract?.contract_type || b.booking_origin || "";
          let contractLabel = "Contrato • Alocação Fixa";
          if (cType.includes("monthly_exclusive"))
            contractLabel = "Contrato • Sala Fixa Mensal";
          else if (cType.includes("fixed_shift"))
            contractLabel = "Contrato • Turno Fixo";
          else if (cType.includes("fixed_daily"))
            contractLabel = "Contrato • Diária Fixa";

          return {
            id: b.id,
            doctorName:
              linkedContract?.specialist_name ||
              profile?.full_name ||
              "Locatário de Contrato",
            specialty: profile?.specialty || "Locatário Contratual / Exclusivo",
            roomName: room?.name || "Sala Excluída",
            date: dateStr,
            time: `${format(startDate, "HH:mm")} - ${format(endDate, "HH:mm")}`,
            ...auditFields,
            status: statusStr,
            rawStatus: b.status,
            type,
            isContract: true,
            pricingLabel: contractLabel,
            grossValueBrl: sessionVal,
            gatewayFeeBrl: gatewayFee,
            netAfterGatewayBrl: netAfterGateway,
            hostPayoutBrl: hostPayout,
            cohostName: null,
            cohostSplitPct: 0,
            cohostPayoutBrl: 0,
            contractPdfUrl: linkedContract?.pdf_url || null,
            notes: bookingNotes,
          };
        }

        const roomCohost = activeCohostByRoomId.get(b.room_id);
        const cohostName = roomCohost?.specialist_name || null;
        const cohostSplitPct = roomCohost
          ? Number(roomCohost.cohost_split_pct || 0)
          : 0;

        const computeAvulsoSplit = (grossVal: number) => {
          const gatewayFee = grossVal * GATEWAY_FEE_RATE;
          const netAfterGateway = Math.max(0, grossVal - gatewayFee);
          const platformFee = netAfterGateway * 0.2;
          const netAfterPlatform = Math.max(0, netAfterGateway - platformFee);
          const cohostPayout =
            cohostSplitPct > 0 ? netAfterPlatform * (cohostSplitPct / 100) : 0;
          const hostPayout = Math.max(0, netAfterPlatform - cohostPayout);
          return {
            gatewayFee,
            netAfterGateway,
            cohostPayout,
            hostPayout,
          };
        };

        const rawTotalCost = Number(b.total_cost || 0);
        const upgradeFee = Number(b.upgrade_fee_amount || 0);
        const discount = couponDiscountMap.get(b.id) || 0;

        const isExplicitWalletOrigin =
          b.booking_origin && String(b.booking_origin).startsWith("wallet_");
        const isLegacyWalletOrigin =
          !b.booking_origin &&
          !hasCustomAgreed &&
          rawTotalCost > 0 &&
          rawTotalCost <= slotUnits * 2;

        if (!isExplicitWalletOrigin && !isLegacyWalletOrigin) {
          const defaultHourly =
            roomTier === "master" ? 80 : roomTier === "vip" ? 45 : 40;
          const baseVal =
            customAgreedVal !== null
              ? customAgreedVal
              : rawTotalCost >= slotUnits * 20
                ? rawTotalCost
                : defaultHourly * slotUnits;
          const grossVal =
            customAgreedVal !== null
              ? customAgreedVal
              : Math.max(0, baseVal + upgradeFee - discount);
          const { gatewayFee, netAfterGateway, cohostPayout, hostPayout } =
            computeAvulsoSplit(grossVal);

          return {
            id: b.id,
            doctorName: profile?.full_name || "Profissional",
            specialty: profile?.specialty || "Profissional de Saúde",
            roomName: room?.name || "Sala Excluída",
            date: dateStr,
            time: `${format(startDate, "HH:mm")} - ${format(endDate, "HH:mm")}`,
            ...auditFields,
            status: statusStr,
            rawStatus: b.status,
            type,
            isContract: false,
            pricingLabel: `${formatTierLabel(roomTier)} • Reserva Direta`,
            grossValueBrl: grossVal,
            gatewayFeeBrl: gatewayFee,
            netAfterGatewayBrl: netAfterGateway,
            hostPayoutBrl: hostPayout,
            cohostName,
            cohostSplitPct,
            cohostPayoutBrl: cohostPayout,
            contractPdfUrl: null,
            notes: bookingNotes,
          };
        }

        const creditsForThisSlot =
          rawTotalCost > 0 && rawTotalCost <= slotUnits * 2
            ? rawTotalCost
            : slotUnits;

        const userTxs = userWalletMap.get(b.user_id) || [];
        const bookingTime = b.created_at
          ? new Date(b.created_at).getTime()
          : startDate.getTime();

        let creditTierUsed: "start" | "vip" | "master" = roomTier;
        const matchingDebit = userTxs.find((tx: any) => {
          if (Number(tx.amount) >= 0) return false;
          const txTime = new Date(tx.created_at).getTime();
          return Math.abs(txTime - bookingTime) <= 10 * 60 * 1000;
        });
        if (matchingDebit?.tier) {
          creditTierUsed = normalizeTier(matchingDebit.tier);
        }

        const compatibleTiers: ("start" | "vip" | "master")[] =
          roomTier === "master"
            ? ["master"]
            : roomTier === "vip"
              ? ["vip", "master"]
              : ["start", "vip", "master"];

        const purchaseCredits = userTxs.filter(
          (tx: any) =>
            Number(tx.amount) > 0 &&
            !String(tx.description || "")
              .toLowerCase()
              .includes("estorno"),
        );

        const validPriorPurchases = purchaseCredits.filter((tx: any) => {
          const createdMs = new Date(tx.created_at).getTime();
          const notAfterBooking = createdMs <= bookingTime + 60 * 1000;
          const notExpiredAtBooking =
            !tx.expires_at || new Date(tx.expires_at).getTime() >= bookingTime;
          return notAfterBooking && notExpiredAtBooking;
        });

        const candidateCredits =
          validPriorPurchases.length > 0
            ? validPriorPurchases
            : purchaseCredits;

        const sourceCreditTx =
          [...candidateCredits]
            .reverse()
            .find((tx: any) => normalizeTier(tx.tier) === creditTierUsed) ||
          [...candidateCredits]
            .reverse()
            .find((tx: any) =>
              compatibleTiers.includes(normalizeTier(tx.tier)),
            ) ||
          candidateCredits[candidateCredits.length - 1];

        let detectedPackageHours: number | null = null;
        if (sourceCreditTx) {
          creditTierUsed = normalizeTier(sourceCreditTx.tier || roomTier);
          const txAmt = Math.round(Number(sourceCreditTx.amount));
          const descMatch = String(sourceCreditTx.description || "").match(
            /(\d+)\s*(?:h|hora|horas|crédito|credito)/i,
          );
          const candidateHours =
            descMatch && Number(descMatch[1]) > 0
              ? Number(descMatch[1])
              : txAmt;
          if (candidateHours > 0 && candidateHours <= 60) {
            detectedPackageHours = candidateHours;
          }
        } else {
          const userSubs = userSubsMap.get(b.user_id) || [];
          const activeSub =
            userSubs.find((s: any) => s.status === "ACTIVE") || userSubs[0];
          if (activeSub) {
            creditTierUsed = normalizeTier(activeSub.tier || roomTier);
            detectedPackageHours = Number(activeSub.hours) || null;
          }
        }

        let { rate: resolvedHourlyRate, matchedHours } =
          getRateFromPackageTable(creditTierUsed, detectedPackageHours);

        if (resolvedHourlyRate === null && creditTierUsed !== roomTier) {
          const fallbackRoomPkg = getRateFromPackageTable(
            roomTier,
            detectedPackageHours,
          );
          resolvedHourlyRate = fallbackRoomPkg.rate;
          matchedHours = fallbackRoomPkg.matchedHours;
        }

        let pricingLabel = "";
        if (resolvedHourlyRate !== null) {
          pricingLabel = matchedHours
            ? `${formatTierLabel(creditTierUsed)} • Pacote ${matchedHours}h`
            : `${formatTierLabel(creditTierUsed)} • Crédito`;
        } else {
          const roomModalityRate = extractRoomModalitiesHourlyRate(
            room?.modalities,
            room?.address_details,
          );
          const categoryObj = room?.category_id
            ? categoriesMap.get(room.category_id)
            : null;
          const categoryRate =
            categoryObj && Number(categoryObj.credit_cost_per_hour) >= 15
              ? Number(categoryObj.credit_cost_per_hour)
              : null;
          const defaultTierRates: Record<"start" | "vip" | "master", number> = {
            start: 33.38,
            vip: 41.13,
            master: 60,
          };
          resolvedHourlyRate =
            roomModalityRate || categoryRate || defaultTierRates[roomTier];
          pricingLabel = `${formatTierLabel(roomTier)} • Tarifa da Sala`;
        }

        const grossVal =
          customAgreedVal !== null
            ? customAgreedVal
            : Math.max(
                0,
                creditsForThisSlot * resolvedHourlyRate + upgradeFee - discount,
              );
        const { gatewayFee, netAfterGateway, cohostPayout, hostPayout } =
          computeAvulsoSplit(grossVal);

        return {
          id: b.id,
          doctorName: profile?.full_name || "Profissional",
          specialty: profile?.specialty || "Profissional de Saúde",
          roomName: room?.name || "Sala Excluída",
          date: dateStr,
          time: `${format(startDate, "HH:mm")} - ${format(endDate, "HH:mm")}`,
          ...auditFields,
          status: statusStr,
          rawStatus: b.status,
          type,
          isContract: false,
          pricingLabel,
          grossValueBrl: grossVal,
          gatewayFeeBrl: gatewayFee,
          netAfterGatewayBrl: netAfterGateway,
          hostPayoutBrl: hostPayout,
          cohostName,
          cohostSplitPct,
          cohostPayoutBrl: cohostPayout,
          contractPdfUrl: null,
          notes: bookingNotes,
        };
      });

      setBookings(formattedBookings);

      setSelectedNoteBooking((prev) => {
        if (!prev) return null;
        return formattedBookings.find((item) => item.id === prev.id) || prev;
      });
    } catch (error) {
      console.error("Erro ao buscar agenda:", error);
    } finally {
      setLoading(false);
    }
  };

  fetchHostBookingsRef.current = fetchHostBookings;

  useEffect(() => {
    fetchHostBookings();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel("host_bookings_live_sync")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "bookings" },
        () => {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            fetchHostBookingsRef.current();
          }, 500);
        },
      )
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [supabase]);

  const inProgressCount = bookings.filter(
    (b) => b.rawStatus === "in_progress",
  ).length;

  const filteredBookings = bookings.filter((b) => {
    if (b.type !== filter) return false;
    if (originFilter === "contract" && !b.isContract) return false;
    if (originFilter === "marketplace" && b.isContract) return false;

    const q = searchQuery.toLowerCase();
    return (
      b.doctorName.toLowerCase().includes(q) ||
      b.roomName.toLowerCase().includes(q) ||
      b.pricingLabel.toLowerCase().includes(q) ||
      (b.notes || "").toLowerCase().includes(q)
    );
  });

  const getStatusBadge = (status: string, rawStatus: string) => {
    if (rawStatus === "in_progress") {
      return (
        <Badge className="bg-blue-600 text-white hover:bg-blue-600 font-bold border-0 inline-flex items-center gap-1.5 shadow-xs">
          <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />
          {status}
        </Badge>
      );
    }
    if (rawStatus === "confirmed" || rawStatus === "completed") {
      return (
        <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100 font-bold border-0">
          <CheckCircle2 className="w-3.5 h-3.5 mr-1" /> {status}
        </Badge>
      );
    }
    if (rawStatus === "cancelled") {
      return (
        <Badge className="bg-red-100 text-red-700 hover:bg-red-100 font-bold border-0">
          <XCircle className="w-3.5 h-3.5 mr-1" /> {status}
        </Badge>
      );
    }
    if (rawStatus === "payment_expired") {
      return (
        <Badge className="bg-slate-200 text-slate-700 hover:bg-slate-200 font-bold border-0">
          <Clock className="w-3.5 h-3.5 mr-1" /> {status}
        </Badge>
      );
    }
    if (rawStatus === "payment_failed") {
      return (
        <Badge className="bg-rose-100 text-rose-700 hover:bg-rose-100 font-bold border-0">
          <AlertCircle className="w-3.5 h-3.5 mr-1" /> {status}
        </Badge>
      );
    }
    return (
      <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 font-bold border-0">
        <AlertCircle className="w-3.5 h-3.5 mr-1" /> {status}
      </Badge>
    );
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center py-32">
        <Loader2 className="w-10 h-10 animate-spin text-[#BF4B24]" />
      </div>
    );
  }

  return (
    <div className="p-4 lg:p-8 animate-in fade-in duration-500 max-w-5xl mx-auto w-full pb-32">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-8">
        <div>
          <h1 className="text-2xl font-black text-slate-900 mb-2">
            Agenda de Reservas & Contratos
          </h1>
          <p className="text-sm text-slate-500 font-medium">
            Acompanhe atendimentos em andamento ao vivo, histórico de criação,
            cancelamentos e repasses (Gateway 4% + Split 80/20).
          </p>
        </div>

        {inProgressCount > 0 && (
          <button
            type="button"
            onClick={() => setFilter("hoje")}
            className="px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold inline-flex items-center gap-2 shadow-sm self-start sm:self-auto cursor-pointer"
          >
            <Activity className="w-4 h-4 animate-pulse" />
            {inProgressCount} sala(s) em andamento agora
          </button>
        )}
      </div>

      <div className="bg-white rounded-2xl p-4 md:p-6 shadow-sm border border-slate-200 mb-6">
        <div className="flex flex-col md:flex-row gap-4">
          <div className="flex bg-slate-100 p-1 rounded-xl w-full md:w-auto overflow-x-auto scrollbar-hide">
            <button
              onClick={() => setFilter("hoje")}
              className={`px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap transition-all ${
                filter === "hoje"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-500 hover:text-slate-900"
              }`}
            >
              Hoje ({bookings.filter((b) => b.type === "hoje").length})
            </button>
            <button
              onClick={() => setFilter("proximos")}
              className={`px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap transition-all ${
                filter === "proximos"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-500 hover:text-slate-900"
              }`}
            >
              Próximos ({bookings.filter((b) => b.type === "proximos").length})
            </button>
            <button
              onClick={() => setFilter("historico")}
              className={`px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap transition-all ${
                filter === "historico"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-500 hover:text-slate-900"
              }`}
            >
              Histórico ({bookings.filter((b) => b.type === "historico").length}
              )
            </button>
          </div>

          <select
            value={originFilter}
            onChange={(e) => setOriginFilter(e.target.value as any)}
            className="h-11 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-bold text-slate-700 outline-none"
          >
            <option value="all">Todas as Origens</option>
            <option value="marketplace">Horas Avulsas</option>
            <option value="contract">Contratos & Turnos Fixos</option>
          </select>

          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
            <Input
              type="text"
              placeholder="Buscar profissional, sala, contrato ou observação..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-10 h-11 bg-slate-50 border-slate-200 rounded-xl w-full"
            />
          </div>
        </div>
      </div>

      <div className="space-y-4">
        {filteredBookings.length === 0 ? (
          <div className="text-center py-16 bg-white rounded-2xl border border-slate-200 border-dashed">
            <CalendarIcon className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <p className="text-slate-500 font-medium">
              {searchQuery
                ? "Nenhuma reserva encontrada para a sua busca."
                : "A agenda está livre neste período."}
            </p>
          </div>
        ) : (
          filteredBookings.map((booking) => {
            const hasNotes = Boolean(
              booking.notes && booking.notes.trim().length > 0,
            );
            const isInactive = INACTIVE_STATUSES.includes(booking.rawStatus);

            return (
              <div
                key={booking.id}
                className={`bg-white rounded-2xl border shadow-sm p-5 hover:border-[#BF4B24]/30 transition-colors ${
                  booking.rawStatus === "in_progress"
                    ? "border-blue-400 ring-2 ring-blue-100 bg-blue-50/20"
                    : booking.isContract
                      ? "border-purple-200 bg-purple-50/10"
                      : "border-slate-200"
                }`}
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="flex items-start gap-4">
                    <div
                      className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 ${
                        booking.rawStatus === "in_progress"
                          ? "bg-blue-100 text-blue-700"
                          : booking.isContract
                            ? "bg-purple-100 text-purple-700"
                            : "bg-orange-50 text-[#BF4B24]"
                      }`}
                    >
                      {booking.isContract ? (
                        <FileText className="w-6 h-6" />
                      ) : (
                        <User className="w-6 h-6" />
                      )}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-lg font-black text-slate-900">
                          {booking.doctorName}
                        </h3>

                        <button
                          type="button"
                          onClick={() => setSelectedNoteBooking(booking)}
                          title={
                            hasNotes
                              ? `Observação da Reserva: ${booking.notes}`
                              : "Ver detalhes, auditoria e observações da reserva"
                          }
                          className={`w-6 h-6 rounded-full inline-flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                            hasNotes
                              ? "bg-blue-600 text-white shadow-sm ring-4 ring-blue-100 animate-pulse"
                              : "bg-slate-100 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                          }`}
                        >
                          <Info className="w-3.5 h-3.5" />
                        </button>

                        {booking.isContract && (
                          <Badge className="bg-purple-100 text-purple-800 border-0 text-[10px] font-black">
                            CONTRATO
                          </Badge>
                        )}
                      </div>

                      <p className="text-sm font-bold text-slate-500">
                        {booking.specialty}
                      </p>

                      <p className="text-[11px] font-semibold text-slate-400 mt-0.5 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Reservada em{" "}
                          {formatSafeDateTime(
                            booking.createdAt,
                            "dd/MM/yyyy 'às' HH:mm",
                          )}
                        </span>
                        {booking.checkinTime && (
                          <span className="inline-flex items-center gap-1 text-blue-700 font-bold">
                            <LogIn className="w-3 h-3" />
                            Check-in às{" "}
                            {formatSafeDateTime(booking.checkinTime, "HH:mm")}
                          </span>
                        )}
                        {booking.checkoutTime && (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                            <LogOut className="w-3 h-3" />
                            Check-out às{" "}
                            {formatSafeDateTime(booking.checkoutTime, "HH:mm")}
                          </span>
                        )}
                      </p>

                      {isInactive &&
                        (booking.cancelledAt ||
                          booking.cancelledByRole ||
                          booking.cancellationOrigin) && (
                          <button
                            type="button"
                            onClick={() => setSelectedNoteBooking(booking)}
                            className="mb-2.5 px-3 py-1.5 rounded-xl bg-red-50 border border-red-200/80 text-[11px] font-semibold text-red-900 flex flex-wrap items-center gap-x-2 gap-y-0.5 hover:bg-red-100/70 transition-colors cursor-pointer text-left"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            <span>
                              <strong>
                                {formatCancellationActor(
                                  booking.cancelledByRole,
                                  booking.cancelledByName,
                                )}
                              </strong>
                              {booking.cancelledAt
                                ? ` em ${formatSafeDateTime(booking.cancelledAt, "dd/MM/yy 'às' HH:mm")}`
                                : ""}
                              {booking.cancellationOrigin
                                ? ` • ${formatCancellationOrigin(booking.cancellationOrigin)}`
                                : ""}
                            </span>
                          </button>
                        )}

                      {hasNotes && (
                        <button
                          type="button"
                          onClick={() => setSelectedNoteBooking(booking)}
                          className="mb-2.5 px-3 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-xs font-bold text-blue-900 flex items-center gap-1.5 hover:bg-blue-100/80 transition-colors cursor-pointer text-left"
                        >
                          <Info className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          <span>Observação: {booking.notes}</span>
                        </button>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1.5 text-xs text-slate-600 bg-slate-100 px-2.5 py-1 rounded-md inline-flex">
                          <MapPin className="w-3.5 h-3.5" />
                          <span className="font-bold">{booking.roomName}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-slate-600 bg-slate-100 px-2.5 py-1 rounded-md inline-flex">
                          <Wallet className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="font-bold">
                            {booking.pricingLabel}
                          </span>
                        </div>
                        {booking.contractPdfUrl && (
                          <a
                            href={booking.contractPdfUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-bold bg-purple-100 text-purple-800 hover:bg-purple-200 px-2.5 py-1 rounded-md transition-colors"
                          >
                            <FileText className="w-3 h-3" />
                            Ver PDF
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>

                      {booking.cohostName && !booking.isContract && (
                        <p className="text-xs font-bold text-purple-700 flex items-center gap-1 mt-2">
                          <Sparkles className="w-3.5 h-3.5" />
                          Sublocação Co-Anfitrião: {booking.cohostName} (
                          {booking.cohostSplitPct}% repassado)
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col md:items-end gap-2 border-t md:border-t-0 border-slate-100 pt-4 md:pt-0">
                    <div className="flex items-center gap-4 text-sm font-bold text-slate-700 bg-slate-50 px-4 py-2 rounded-xl border border-slate-100">
                      <div className="flex items-center gap-1.5">
                        <CalendarIcon className="w-4 h-4 text-[#BF4B24]" />
                        {booking.date}
                      </div>
                      <div className="w-px h-4 bg-slate-300"></div>
                      <div className="flex items-center gap-1.5">
                        <Clock className="w-4 h-4 text-[#BF4B24]" />
                        {booking.time}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 self-start md:self-end mt-1 tabular-nums">
                      <div className="text-left md:text-right">
                        <p className="text-xs font-bold text-slate-400">
                          Bruto: R${" "}
                          {booking.grossValueBrl.toLocaleString("pt-BR", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{" "}
                          <span className="text-[10px] text-slate-400">
                            (-4% gateway: R${" "}
                            {booking.gatewayFeeBrl.toLocaleString("pt-BR", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                            )
                          </span>
                        </p>
                        <p className="text-sm font-black text-emerald-600">
                          Seu Repasse: R${" "}
                          {booking.hostPayoutBrl.toLocaleString("pt-BR", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </p>
                      </div>
                      {getStatusBadge(booking.status, booking.rawStatus)}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <Dialog
        open={Boolean(selectedNoteBooking)}
        onOpenChange={(open) => !open && setSelectedNoteBooking(null)}
      >
        <DialogContent className="sm:max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Info className="w-5 h-5 text-blue-600" />
              Detalhes e Auditoria da Reserva
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              {selectedNoteBooking
                ? `${selectedNoteBooking.doctorName} • ${selectedNoteBooking.roomName} (${selectedNoteBooking.date} às ${selectedNoteBooking.time})`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {selectedNoteBooking && (
            <div className="py-2 space-y-3">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs tabular-nums">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Linha do Tempo
                </p>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Reserva feita em:</span>
                  <span className="font-bold text-slate-900">
                    {formatSafeDateTime(
                      selectedNoteBooking.createdAt,
                      "dd/MM/yyyy 'às' HH:mm:ss",
                    )}
                  </span>
                </div>
                {selectedNoteBooking.checkinTime && (
                  <div className="flex justify-between gap-2 text-blue-700">
                    <span>Check-in realizado:</span>
                    <span className="font-bold">
                      {formatSafeDateTime(
                        selectedNoteBooking.checkinTime,
                        "dd/MM/yyyy 'às' HH:mm:ss",
                      )}
                    </span>
                  </div>
                )}
                {selectedNoteBooking.checkoutTime && (
                  <div className="flex justify-between gap-2 text-emerald-700">
                    <span>Check-out realizado:</span>
                    <span className="font-bold">
                      {formatSafeDateTime(
                        selectedNoteBooking.checkoutTime,
                        "dd/MM/yyyy 'às' HH:mm:ss",
                      )}
                    </span>
                  </div>
                )}
              </div>

              {(INACTIVE_STATUSES.includes(selectedNoteBooking.rawStatus) ||
                selectedNoteBooking.cancelledAt) && (
                <div className="p-3.5 rounded-xl bg-red-50/80 border border-red-200 space-y-1.5 text-xs tabular-nums">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-red-700 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Auditoria de{" "}
                    {selectedNoteBooking.rawStatus === "cancelled"
                      ? "Cancelamento"
                      : "Não Efetivação"}
                  </p>
                  <div className="flex justify-between gap-2">
                    <span className="text-red-900/70">Data e hora:</span>
                    <span className="font-bold text-red-950">
                      {formatSafeDateTime(
                        selectedNoteBooking.cancelledAt,
                        "dd/MM/yyyy 'às' HH:mm:ss",
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-red-900/70">Quem realizou:</span>
                    <span className="font-bold text-red-950">
                      {formatCancellationActor(
                        selectedNoteBooking.cancelledByRole,
                        selectedNoteBooking.cancelledByName,
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-red-900/70">Origem:</span>
                    <span className="font-semibold text-red-950">
                      {formatCancellationOrigin(
                        selectedNoteBooking.cancellationOrigin,
                      )}
                    </span>
                  </div>
                  {selectedNoteBooking.cancellationReason && (
                    <div className="pt-1.5 border-t border-red-200/80">
                      <span className="text-[10px] font-bold uppercase text-red-700 block">
                        Motivo
                      </span>
                      <p className="text-red-950 font-medium leading-relaxed">
                        {selectedNoteBooking.cancellationReason}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selectedNoteBooking.notes ? (
                <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 text-sm font-semibold text-blue-950 leading-relaxed">
                  {selectedNoteBooking.notes}
                </div>
              ) : (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
                  Nenhuma observação especial foi registrada pela administração
                  para este agendamento.
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-slate-900 text-white text-xs space-y-1.5 tabular-nums">
                <div className="flex justify-between text-slate-300">
                  <span>Valor Bruto da Reserva:</span>
                  <span className="font-bold text-white">
                    R${" "}
                    {selectedNoteBooking.grossValueBrl.toLocaleString("pt-BR", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </div>
                <div className="flex justify-between text-red-300">
                  <span>(-) Taxa de Pagamento / Gateway (4%):</span>
                  <span>
                    - R${" "}
                    {selectedNoteBooking.gatewayFeeBrl.toLocaleString("pt-BR", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </div>
                <div className="flex justify-between text-slate-200 border-t border-slate-800 pt-1">
                  <span>(=) Base Líquida Pós-Gateway:</span>
                  <span className="font-bold">
                    R${" "}
                    {selectedNoteBooking.netAfterGatewayBrl.toLocaleString(
                      "pt-BR",
                      {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      },
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-emerald-400 pt-1">
                  <span>Seu Repasse Líquido (80% pós-taxa):</span>
                  <span className="font-black">
                    R${" "}
                    {selectedNoteBooking.hostPayoutBrl.toLocaleString("pt-BR", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              onClick={() => setSelectedNoteBooking(null)}
              className="w-full sm:w-auto bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl"
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
