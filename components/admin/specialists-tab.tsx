"use client";

import { useState, useEffect, useRef } from "react";
import { createClient } from "@/utils/supabase/client";
import { computeWalletBalancesFIFO } from "@/utils/wallet-ledger";
import {
  Search,
  Mail,
  Phone,
  MapPin,
  Calendar as CalendarIcon,
  Clock,
  TrendingUp,
  Wallet,
  Stethoscope,
  ChevronLeft,
  Loader2,
  Ban,
  CheckCircle2,
  Users,
  CreditCard,
  PlusCircle,
  AlertTriangle,
  Shield,
  Star,
  Crown,
  IdCard,
  Cake,
  CalendarClock,
  ArrowDownRight,
  ArrowUpRight,
  Receipt,
  FileSpreadsheet,
  Gem,
  LogIn,
  LogOut,
  Activity,
  QrCode,
  RotateCcw,
  Sparkles,
  Gift,
  Building2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { format, parseISO, differenceInDays } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useToast } from "@/hooks/use-toast";

const ACTIVE_FINANCIAL_STATUSES = ["confirmed", "in_progress", "completed"];
const INACTIVE_STATUSES = ["cancelled", "payment_expired", "payment_failed"];

interface Specialist {
  id: string;
  full_name: string;
  avatar_url: string | null;
  specialty: string;
  council: string;
  council_number: string;
  cpf: string;
  birth_date: string | null;
  address: string;
  city: string;
  state: string;
  created_at: string;
  phone: string;
  email: string;
  ltv: number;
  bookingsCount: number;
  canceledCount: number;
  unpaidCount: number;
  lastBookingDate: string | null;
  tier: "Iniciante" | "Bronze" | "Prata" | "Ouro" | "Diamante";
  status: "active" | "pending" | "blocked";
  walletBalance: number;
  walletBalances: { start: number; vip: number; master: number };
  plan: string;
}

type TxCategoryKind =
  | "subscription"
  | "usage"
  | "refund"
  | "admin_manual"
  | "gift_in"
  | "gift_out"
  | "extension"
  | "other";

interface ParsedTransactionMeta {
  kind: TxCategoryKind;
  kindLabel: string;
  kindBadgeClass: string;
  cleanDescription: string;
  paymentMethod: "PIX" | "Cartão" | null;
  paidBrl: number | null;
  hourlyRateBrl: number | null;
  asaasPaymentId: string | null;
  bookingRefPrefix: string | null;
  tierLabel: string;
  isCreditTx: boolean;
}

function normalizeTier(tier?: string | null): "start" | "vip" | "master" {
  const t = (tier || "start").toLowerCase().trim();
  if (t.includes("master") || t.includes("premium")) return "master";
  if (t.includes("vip")) return "vip";
  return "start";
}

function formatTierDisplay(tier?: string | null): string {
  const norm = normalizeTier(tier);
  if (norm === "master") return "Premium";
  if (norm === "vip") return "VIP";
  return "Basic";
}

function calculateSlotUnits(startIso: string, endIso: string): number {
  const diffMinutes =
    (new Date(endIso).getTime() - new Date(startIso).getTime()) / (1000 * 60);
  if (diffMinutes <= 0) return 1;
  if (diffMinutes >= 45 && diffMinutes <= 65) return 1;
  return Math.max(1, Math.round(diffMinutes / 55));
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

function isCreditTxValue(type: string, amount: number): boolean {
  return (
    amount > 0 ||
    [
      "credit",
      "deposit",
      "recharge",
      "package_purchase",
      "admin_bonus",
      "refund",
      "transfer_in",
    ].includes(String(type || "").toLowerCase())
  );
}

function parseTransactionMeta(tx: any): ParsedTransactionMeta {
  const rawDesc = String(tx.description || "").trim();
  const descLower = rawDesc.toLowerCase();
  const typeLower = String(tx.type || "")
    .toLowerCase()
    .trim();
  const amount = Number(tx.amount || 0);
  const credit = isCreditTxValue(typeLower, amount);

  const viaMatch = rawDesc.match(/\[Via:([^\]]+)\]/i);
  let paymentMethod: "PIX" | "Cartão" | null = null;
  if (viaMatch) {
    paymentMethod = viaMatch[1].toUpperCase().includes("PIX")
      ? "PIX"
      : "Cartão";
  } else if (descLower.includes("pix")) {
    paymentMethod = "PIX";
  } else if (descLower.includes("cartão") || descLower.includes("cartao")) {
    paymentMethod = "Cartão";
  }

  const paidMatch = rawDesc.match(/\[Paid:(\d+(?:\.\d+)?)\]/i);
  const paidBrl =
    paidMatch && Number(paidMatch[1]) > 0 ? Number(paidMatch[1]) : null;

  const rateMatch = rawDesc.match(/\[Rate:(\d+(?:\.\d+)?)\]/i);
  const hourlyRateBrl =
    rateMatch && Number(rateMatch[1]) > 0 ? Number(rateMatch[1]) : null;

  const asaasMatch = rawDesc.match(/\[Asaas:([^\]]+)\]/i);
  const asaasPaymentId = asaasMatch ? asaasMatch[1].trim() : null;

  const bookingRefMatch = rawDesc.match(/\[#([a-f0-9]{6,12})\]/i);
  const bookingRefPrefix = bookingRefMatch
    ? bookingRefMatch[1].toLowerCase()
    : null;

  const cleanDescription = rawDesc
    .replace(/\[Asaas:[^\]]+\]/gi, "")
    .replace(/\[Paid:[^\]]+\]/gi, "")
    .replace(/\[Rate:[^\]]+\]/gi, "")
    .replace(/\[Via:[^\]]+\]/gi, "")
    .replace(/\[#[a-f0-9]+\]/gi, "")
    .replace(/\[Admin Manual\]/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s*-\s*$/g, "")
    .trim();

  let kind: TxCategoryKind = "other";
  let kindLabel = credit ? "Crédito na Carteira" : "Débito na Carteira";
  let kindBadgeClass = credit
    ? "bg-emerald-50 text-emerald-700"
    : "bg-slate-100 text-slate-700";

  if (typeLower === "refund" || descLower.includes("estorno")) {
    kind = "refund";
    kindLabel = "Estorno de Cancelamento";
    kindBadgeClass = "bg-blue-50 text-blue-700";
  } else if (typeLower === "transfer_in") {
    kind = "gift_in";
    kindLabel = "Fusion Gift Recebido";
    kindBadgeClass = "bg-amber-50 text-amber-800";
  } else if (typeLower === "transfer_out") {
    kind = "gift_out";
    kindLabel = "Fusion Gift Enviado";
    kindBadgeClass = "bg-amber-50 text-amber-800";
  } else if (
    typeLower === "admin_bonus" ||
    typeLower === "admin_manual" ||
    descLower.includes("admin manual") ||
    descLower.includes("bônus admin") ||
    descLower.includes("ajuste admin") ||
    descLower.includes("cortesia")
  ) {
    kind = "admin_manual";
    kindLabel = credit ? "Cortesia / Crédito Admin" : "Ajuste Admin";
    kindBadgeClass = "bg-purple-50 text-purple-700";
  } else if (
    typeLower === "package_purchase" ||
    descLower.includes("assinatura") ||
    descLower.includes("fusion pass") ||
    Boolean(asaasPaymentId)
  ) {
    kind = "subscription";
    kindLabel = "Assinatura Fusion Pass+";
    kindBadgeClass = "bg-emerald-50 text-emerald-700";
  } else if (descLower.includes("extensão") || descLower.includes("extensao")) {
    kind = "extension";
    kindLabel = "Extensão de Sessão";
    kindBadgeClass = "bg-orange-50 text-[#BF4B24]";
  } else if (
    !credit ||
    typeLower === "booking" ||
    typeLower === "usage" ||
    descLower.includes("reserva")
  ) {
    kind = "usage";
    kindLabel = "Uso em Reserva";
    kindBadgeClass = "bg-orange-50 text-[#BF4B24]";
  }

  return {
    kind,
    kindLabel,
    kindBadgeClass,
    cleanDescription:
      cleanDescription || (credit ? "Entrada de créditos" : "Uso em reserva"),
    paymentMethod,
    paidBrl,
    hourlyRateBrl,
    asaasPaymentId,
    bookingRefPrefix,
    tierLabel: formatTierDisplay(tx.tier),
    isCreditTx: credit,
  };
}

const exportToCSV = (headers: string[], rows: any[][], filename: string) => {
  const csvContent = [
    headers.join(";"),
    ...rows.map((row) =>
      row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(";"),
    ),
  ].join("\n");

  const blob = new Blob(["\ufeff", csvContent], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute(
    "download",
    `${filename}_${format(new Date(), "dd-MM-yyyy")}.csv`,
  );
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

export function AdminSpecialistsTab() {
  const [supabase] = useState(() => createClient());
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [specialists, setSpecialists] = useState<Specialist[]>([]);

  const [search, setSearch] = useState("");
  const [councilFilter, setCouncilFilter] = useState("all");

  const [selectedProfile, setSelectedProfile] = useState<Specialist | null>(
    null,
  );

  const [profileBookings, setProfileBookings] = useState<any[]>([]);
  const [profileTransactions, setProfileTransactions] = useState<any[]>([]);
  const [profileLoading, setProfileLoading] = useState(false);

  const [tierBaseRates, setTierBaseRates] = useState<
    Record<"start" | "vip" | "master", number>
  >({
    start: 33.38,
    vip: 41.13,
    master: 60,
  });

  const [dossierTab, setDossierTab] = useState<"bookings" | "transactions">(
    "bookings",
  );

  const [bookingFilter, setBookingFilter] = useState<
    "all" | "30" | "90" | "custom"
  >("all");
  const [bookingStatusFilter, setBookingStatusFilter] = useState<string>("all");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");

  const [txFilter, setTxFilter] = useState<"all" | "in" | "out" | "refund">(
    "all",
  );

  const [creditModalOpen, setCreditModalOpen] = useState(false);
  const [creditAmount, setCreditAmount] = useState("");
  const [creditTier, setCreditTier] = useState<"start" | "vip" | "master">(
    "start",
  );
  const [actionLoading, setActionLoading] = useState(false);

  const loadDossierDataRef = useRef<(specialistId: string) => Promise<void>>(
    async () => {},
  );

  useEffect(() => {
    fetchSpecialists();
  }, [supabase]);

  const loadDossierData = async (specialistId: string) => {
    try {
      const [bRes, tRes] = await Promise.all([
        supabase
          .from("bookings")
          .select(
            `id, created_at, start_time, end_time, checkin_time, checkout_time, cancelled_at, cancelled_by, cancelled_by_role, cancellation_origin, cancellation_reason, total_cost, agreed_value_brl, status, booking_origin, asaas_payment_id, rooms (name, tier, image_url)`,
          )
          .eq("user_id", specialistId)
          .order("start_time", { ascending: false }),
        supabase
          .from("wallet_transactions")
          .select("*")
          .eq("user_id", specialistId)
          .order("created_at", { ascending: false }),
      ]);

      const rawBookings = bRes.data || [];
      const cancellerIds = Array.from(
        new Set(rawBookings.map((b: any) => b.cancelled_by).filter(Boolean)),
      );

      let cancellerNameMap = new Map<string, string>();
      if (cancellerIds.length > 0) {
        const { data: cancellers } = await supabase
          .from("profiles")
          .select("id, full_name")
          .in("id", cancellerIds);
        cancellerNameMap = new Map(
          (cancellers || []).map((c: any) => [c.id, c.full_name || ""]),
        );
      }

      const enrichedBookings = rawBookings.map((b: any) => ({
        ...b,
        cancelled_by_name: b.cancelled_by
          ? cancellerNameMap.get(b.cancelled_by) || null
          : null,
      }));

      setProfileBookings(enrichedBookings);
      if (tRes.data) setProfileTransactions(tRes.data);
    } catch (err) {
      console.error("Erro ao carregar dossiê:", err);
    }
  };

  loadDossierDataRef.current = loadDossierData;

  useEffect(() => {
    if (!selectedProfile?.id) return;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`admin_specialist_dossier_${selectedProfile.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bookings",
          filter: `user_id=eq.${selectedProfile.id}`,
        },
        () => {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            loadDossierDataRef.current(selectedProfile.id);
          }, 500);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "wallet_transactions",
          filter: `user_id=eq.${selectedProfile.id}`,
        },
        () => {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            loadDossierDataRef.current(selectedProfile.id);
          }, 500);
        },
      )
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [supabase, selectedProfile?.id]);

  const fetchSpecialists = async () => {
    setLoading(true);
    try {
      const [profilesRes, bookingsRes, transactionsRes, packagesRes, roomsRes] =
        await Promise.all([
          supabase
            .from("profiles")
            .select("*")
            .order("created_at", { ascending: false }),
          supabase
            .from("bookings")
            .select(
              "id, user_id, room_id, total_cost, agreed_value_brl, start_time, end_time, status",
            ),
          supabase
            .from("wallet_transactions")
            .select(
              "id, user_id, amount, type, description, tier, created_at, expires_at",
            )
            .order("created_at", { ascending: true }),
          supabase.from("packages").select("tier, hours, price"),
          supabase.from("rooms").select("id, tier"),
        ]);

      if (profilesRes.error) throw profilesRes.error;
      if (bookingsRes.error) throw bookingsRes.error;
      if (transactionsRes.error) throw transactionsRes.error;

      const profiles = profilesRes.data || [];
      const bookings = bookingsRes.data || [];
      const transactions = transactionsRes.data || [];
      const packages = packagesRes.data || [];
      const rooms = roomsRes.data || [];

      const roomTierMap = new Map<string, "start" | "vip" | "master">(
        rooms.map((r: any) => [r.id, normalizeTier(r.tier)]),
      );

      const computedTierRates: Record<"start" | "vip" | "master", number> = {
        start: 33.38,
        vip: 41.13,
        master: 60,
      };

      (["start", "vip", "master"] as const).forEach((t) => {
        const tierPkgs = packages.filter(
          (p: any) => normalizeTier(p.tier) === t && Number(p.price) > 0,
        );
        if (tierPkgs.length > 0) {
          const pkg8 =
            tierPkgs.find((p: any) => Number(p.hours) === 8) || tierPkgs[0];
          const h = Math.max(1, Number(pkg8.hours) || 1);
          const rawP = Number(pkg8.price);
          computedTierRates[t] = h > 1 && rawP > 120 ? rawP / h : rawP;
        }
      });
      setTierBaseRates(computedTierRates);

      const txByUserMap = new Map<string, any[]>();
      transactions.forEach((tx: any) => {
        const list = txByUserMap.get(tx.user_id) || [];
        list.push(tx);
        txByUserMap.set(tx.user_id, list);
      });

      const processedData: Specialist[] = profiles.map((p: any) => {
        const userBookings = bookings.filter((b: any) => b.user_id === p.id);

        const validBookings = userBookings.filter((b: any) =>
          ACTIVE_FINANCIAL_STATUSES.includes(b.status),
        );

        const ltv = validBookings.reduce((acc: number, curr: any) => {
          if (Number(curr.agreed_value_brl) > 0) {
            return acc + Number(curr.agreed_value_brl);
          }
          const slotUnits =
            curr.start_time && curr.end_time
              ? calculateSlotUnits(curr.start_time, curr.end_time)
              : 1;
          const rawCost = Number(curr.total_cost || 0);
          if (rawCost >= slotUnits * 20) {
            return acc + rawCost;
          }
          const rTier = roomTierMap.get(curr.room_id) || "start";
          return acc + slotUnits * computedTierRates[rTier];
        }, 0);

        const bookingsCount = validBookings.length;
        const canceledCount = userBookings.filter(
          (b: any) => b.status === "cancelled",
        ).length;
        const unpaidCount = userBookings.filter(
          (b: any) =>
            b.status === "payment_expired" || b.status === "payment_failed",
        ).length;

        const lastBooking = [...validBookings].sort(
          (a: any, b: any) =>
            new Date(b.start_time).getTime() - new Date(a.start_time).getTime(),
        )[0];

        const isProfileComplete = Boolean(
          p.cpf && p.address_street && p.birth_date,
        );

        let tier: Specialist["tier"] = "Iniciante";

        if (!isProfileComplete) {
          tier = "Iniciante";
        } else if (bookingsCount < 10) {
          tier = "Bronze";
        } else if (bookingsCount < 30) {
          tier = "Prata";
        } else if (bookingsCount < 100) {
          tier = "Ouro";
        } else {
          tier = "Diamante";
        }

        const rawSpecialty = p.specialty || "Clínico Geral";
        let council = p.council || "CRM";
        if (!p.council) {
          if (rawSpecialty.toLowerCase().includes("psico")) council = "CRP";
          if (rawSpecialty.toLowerCase().includes("odonto")) council = "CRO";
          if (rawSpecialty.toLowerCase().includes("fisio")) council = "CREFITO";
          if (rawSpecialty.toLowerCase().includes("nutri")) council = "CRN";
        }

        const userTransactions = txByUserMap.get(p.id) || [];
        const fifo = computeWalletBalancesFIFO(userTransactions);
        const plan = p.subscription_plan || "Básico (Start)";

        const fullAddress = p.address_street
          ? `${p.address_street}, ${p.address_number || "S/N"} ${p.address_complement ? `(${p.address_complement})` : ""} - ${p.address_neighborhood || ""}`
          : "Endereço não preenchido";

        return {
          id: p.id,
          full_name: p.full_name || "Usuário sem nome",
          avatar_url: p.avatar_url,
          specialty: rawSpecialty,
          council: council,
          council_number: p.council_number || "Pendente",
          cpf: p.cpf || "Pendente",
          birth_date: p.birth_date || null,
          address: fullAddress,
          city: p.address_city || "Não informada",
          state: p.address_state || "RN",
          created_at: p.created_at || new Date().toISOString(),
          phone: p.whatsapp || p.phone || "Não informado",
          email: p.email || "E-mail protegido/Não sincronizado",
          ltv,
          bookingsCount,
          canceledCount,
          unpaidCount,
          lastBookingDate: lastBooking ? lastBooking.start_time : null,
          tier,
          status: "active",
          walletBalance: fifo.total,
          walletBalances: {
            start: fifo.start,
            vip: fifo.vip,
            master: fifo.master,
          },
          plan,
        };
      });

      const finalList = processedData.filter(
        (s) => s.specialty || s.bookingsCount > 0 || s.tier !== "Iniciante",
      );
      setSpecialists(finalList);

      try {
        const targetId = sessionStorage.getItem(
          "fusion_admin_selected_specialist_id",
        );
        const targetName = sessionStorage.getItem(
          "fusion_admin_selected_specialist_name",
        );

        if (targetId || targetName) {
          sessionStorage.removeItem("fusion_admin_selected_specialist_id");
          sessionStorage.removeItem("fusion_admin_selected_specialist_name");

          const matchedSpecialist =
            processedData.find((s) => s.id === targetId) ||
            processedData.find(
              (s) =>
                targetName &&
                s.full_name.toLowerCase() === targetName.toLowerCase(),
            );

          if (matchedSpecialist) {
            handleOpenProfile(matchedSpecialist);
          }
        }
      } catch {}
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Erro de Conexão",
        description: err.message,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleOpenProfile = async (specialist: Specialist) => {
    setSelectedProfile(specialist);
    setProfileLoading(true);
    setDossierTab("bookings");
    setBookingFilter("all");
    setBookingStatusFilter("all");
    setTxFilter("all");

    await loadDossierData(specialist.id);
    setProfileLoading(false);
  };

  const handleAddCredits = async () => {
    if (!selectedProfile || !creditAmount || !creditTier) return;

    setActionLoading(true);
    try {
      const hours = parseInt(creditAmount, 10);
      if (isNaN(hours) || hours === 0)
        throw new Error(
          "Informe uma quantidade de horas válida diferente de zero.",
        );

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 30);

      const { error: txError } = await supabase
        .from("wallet_transactions")
        .insert({
          user_id: selectedProfile.id,
          amount: hours,
          type: hours > 0 ? "admin_bonus" : "debit",
          tier: creditTier,
          description:
            hours > 0
              ? `[Admin Manual] Bônus Admin: ${formatTierDisplay(creditTier)} (+${hours}h)`
              : `[Admin Manual] Ajuste Admin: ${formatTierDisplay(creditTier)} (${hours}h)`,
          expires_at: hours > 0 ? expiresAt.toISOString() : null,
        });

      if (txError) throw txError;

      const { data: tData } = await supabase
        .from("wallet_transactions")
        .select("*")
        .eq("user_id", selectedProfile.id)
        .order("created_at", { ascending: false });

      if (tData) {
        setProfileTransactions(tData);
        const fifo = computeWalletBalancesFIFO([...tData].reverse());
        const updatedProfile = {
          ...selectedProfile,
          walletBalance: fifo.total,
          walletBalances: {
            start: fifo.start,
            vip: fifo.vip,
            master: fifo.master,
          },
        };
        setSelectedProfile(updatedProfile);
        setSpecialists((prev) =>
          prev.map((s) => (s.id === updatedProfile.id ? updatedProfile : s)),
        );
      }

      toast({
        title: "Créditos Injetados com Sucesso!",
        description: `${hours} Horas (${formatTierDisplay(creditTier)}) aplicadas na carteira de ${selectedProfile.full_name}.`,
      });

      setCreditModalOpen(false);
      setCreditAmount("");
      setCreditTier("start");
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Erro ao Injetar Créditos",
        description: error.message,
      });
    } finally {
      setActionLoading(false);
    }
  };

  const resolveBookingBrlValue = (b: any): number => {
    if (Number(b.agreed_value_brl) > 0) return Number(b.agreed_value_brl);
    const slotUnits =
      b.start_time && b.end_time
        ? calculateSlotUnits(b.start_time, b.end_time)
        : 1;
    const rawCost = Number(b.total_cost || 0);
    if (rawCost >= slotUnits * 20) return rawCost;
    const rTier = normalizeTier(b.rooms?.tier);
    return slotUnits * tierBaseRates[rTier];
  };

  const getBookingStatusBadge = (status: string) => {
    switch (status) {
      case "confirmed":
        return (
          <Badge className="bg-emerald-50 text-emerald-700 border-0 font-bold text-[10px]">
            Confirmada
          </Badge>
        );
      case "in_progress":
        return (
          <Badge className="bg-blue-600 text-white border-0 font-bold text-[10px] inline-flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />
            Em andamento
          </Badge>
        );
      case "completed":
        return (
          <Badge className="bg-slate-100 text-slate-700 border-0 font-bold text-[10px]">
            Concluída
          </Badge>
        );
      case "pending_payment":
        return (
          <Badge className="bg-amber-50 text-amber-800 border-0 font-bold text-[10px]">
            Pagamento pendente
          </Badge>
        );
      case "payment_expired":
        return (
          <Badge className="bg-slate-200 text-slate-700 border-0 font-bold text-[10px]">
            Pagamento não efetuado
          </Badge>
        );
      case "payment_failed":
        return (
          <Badge className="bg-rose-50 text-rose-700 border-0 font-bold text-[10px]">
            Pagamento recusado
          </Badge>
        );
      case "cancelled":
        return (
          <Badge className="bg-red-50 text-red-700 border-0 font-bold text-[10px]">
            Cancelada
          </Badge>
        );
      case "no_show":
        return (
          <Badge className="bg-slate-200 text-slate-700 border-0 font-bold text-[10px]">
            Não compareceu
          </Badge>
        );
      default:
        return (
          <Badge variant="outline" className="text-[10px]">
            {status}
          </Badge>
        );
    }
  };

  const findLinkedBookingForTx = (
    tx: any,
    meta: ParsedTransactionMeta,
  ): any | null => {
    if (profileBookings.length === 0) return null;

    if (meta.bookingRefPrefix) {
      const exact = profileBookings.find((b) =>
        String(b.id || "")
          .toLowerCase()
          .startsWith(meta.bookingRefPrefix!),
      );
      if (exact) return exact;
    }

    if (
      meta.kind !== "usage" &&
      meta.kind !== "refund" &&
      meta.kind !== "extension"
    ) {
      return null;
    }

    const txMs = tx.created_at ? new Date(tx.created_at).getTime() : 0;
    if (!txMs) return null;
    const descLower = String(tx.description || "").toLowerCase();

    if (meta.kind === "refund") {
      const matchCancelled = profileBookings.find((b) => {
        if (b.status !== "cancelled") return false;
        const roomName = String(b.rooms?.name || "").toLowerCase();
        if (!roomName || !descLower.includes(roomName)) return false;
        if (b.cancelled_at) {
          return (
            Math.abs(new Date(b.cancelled_at).getTime() - txMs) <= 3 * 60 * 1000
          );
        }
        return false;
      });
      if (matchCancelled) return matchCancelled;
    }

    return (
      profileBookings.find((b) => {
        const roomName = String(b.rooms?.name || "").toLowerCase();
        if (!roomName || !descLower.includes(roomName) || !b.created_at)
          return false;
        return (
          Math.abs(new Date(b.created_at).getTime() - txMs) <= 3 * 60 * 1000
        );
      }) || null
    );
  };

  const renderTxIcon = (meta: ParsedTransactionMeta) => {
    switch (meta.kind) {
      case "subscription":
        return <Sparkles className="w-4 h-4 text-emerald-600" />;
      case "refund":
        return <RotateCcw className="w-4 h-4 text-blue-600" />;
      case "gift_in":
      case "gift_out":
        return <Gift className="w-4 h-4 text-amber-600" />;
      case "admin_manual":
        return <Crown className="w-4 h-4 text-purple-600" />;
      case "usage":
      case "extension":
        return <ArrowUpRight className="w-4 h-4 text-[#BF4B24]" />;
      default:
        return meta.isCreditTx ? (
          <ArrowDownRight className="w-4 h-4 text-emerald-600" />
        ) : (
          <ArrowUpRight className="w-4 h-4 text-slate-500" />
        );
    }
  };

  const exportBookings = (dataToExport: any[]) => {
    const headers = [
      "ID Reserva",
      "Sala",
      "Categoria",
      "Reservada Em",
      "Data/Período",
      "Check-in",
      "Check-out",
      "Status",
      "Cancelada/Expirada Em",
      "Responsável Cancelamento",
      "Origem Cancelamento",
      "Motivo Cancelamento",
      "Custo (CR)",
      "Equivalente (R$)",
    ];
    const rows = dataToExport.map((b) => {
      const slotUnits =
        b.start_time && b.end_time
          ? calculateSlotUnits(b.start_time, b.end_time)
          : 1;
      const valBrl = resolveBookingBrlValue(b);
      return [
        b.id,
        b.rooms?.name || "Desconhecida",
        formatTierDisplay(b.rooms?.tier),
        formatSafeDateTime(b.created_at, "dd/MM/yyyy HH:mm:ss"),
        `${formatSafeDateTime(b.start_time, "dd/MM/yyyy")} (${formatSafeDateTime(b.start_time, "HH:mm")} às ${formatSafeDateTime(b.end_time, "HH:mm")})`,
        b.checkin_time
          ? formatSafeDateTime(b.checkin_time, "dd/MM/yyyy HH:mm")
          : "",
        b.checkout_time
          ? formatSafeDateTime(b.checkout_time, "dd/MM/yyyy HH:mm")
          : "",
        b.status,
        b.cancelled_at
          ? formatSafeDateTime(b.cancelled_at, "dd/MM/yyyy HH:mm:ss")
          : "",
        b.cancelled_by_role
          ? formatCancellationActor(b.cancelled_by_role, b.cancelled_by_name)
          : "",
        b.cancellation_origin
          ? formatCancellationOrigin(b.cancellation_origin)
          : "",
        b.cancellation_reason || "",
        slotUnits,
        valBrl.toFixed(2).replace(".", ","),
      ];
    });
    exportToCSV(
      headers,
      rows,
      `Reservas_${selectedProfile?.full_name.replace(/\s+/g, "_")}`,
    );
  };

  const exportTransactions = (dataToExport: any[]) => {
    const headers = [
      "ID Transação",
      "Data e Hora",
      "Tipo",
      "Descrição",
      "Fluxo",
      "Categoria",
      "Valor (CR)",
      "Método",
      "Valor Pago (R$)",
      "Tarifa/h (R$)",
      "Validade",
      "Ref. Asaas",
    ];
    const rows = dataToExport.map((tx) => {
      const meta = parseTransactionMeta(tx);
      return [
        tx.id,
        formatSafeDateTime(tx.created_at, "dd/MM/yyyy HH:mm:ss"),
        meta.kindLabel,
        meta.cleanDescription,
        meta.isCreditTx ? "Entrada" : "Saída",
        meta.tierLabel,
        tx.amount,
        meta.paymentMethod || "",
        meta.paidBrl !== null ? meta.paidBrl.toFixed(2).replace(".", ",") : "",
        meta.hourlyRateBrl !== null
          ? meta.hourlyRateBrl.toFixed(2).replace(".", ",")
          : "",
        tx.expires_at ? formatSafeDateTime(tx.expires_at, "dd/MM/yyyy") : "",
        meta.asaasPaymentId || "",
      ];
    });
    exportToCSV(
      headers,
      rows,
      `Extrato_${selectedProfile?.full_name.replace(/\s+/g, "_")}`,
    );
  };

  const totalLTV = specialists.reduce((acc, curr) => acc + curr.ltv, 0);
  const activeThisMonth = specialists.filter(
    (s) =>
      s.lastBookingDate &&
      new Date(s.lastBookingDate).getMonth() === new Date().getMonth(),
  ).length;

  const filteredSpecialists = specialists.filter((s) => {
    const matchesSearch =
      s.full_name.toLowerCase().includes(search.toLowerCase()) ||
      s.council_number.includes(search) ||
      s.cpf.includes(search);
    const matchesCouncil =
      councilFilter === "all" ? true : s.council === councilFilter;
    return matchesSearch && matchesCouncil;
  });

  const getTierBadge = (tier: string) => {
    switch (tier) {
      case "Diamante":
        return (
          <Badge className="bg-cyan-100 text-cyan-700 border-0 font-bold px-2 py-0.5">
            <Gem className="w-3.5 h-3.5 mr-1" /> Diamante
          </Badge>
        );
      case "Ouro":
        return (
          <Badge className="bg-amber-100 text-amber-700 border-0 font-bold px-2 py-0.5">
            <Crown className="w-3.5 h-3.5 mr-1" /> Ouro
          </Badge>
        );
      case "Prata":
        return (
          <Badge className="bg-slate-200 text-slate-700 border-0 font-bold px-2 py-0.5">
            <Star className="w-3.5 h-3.5 mr-1" /> Prata
          </Badge>
        );
      case "Bronze":
        return (
          <Badge className="bg-orange-100 text-orange-700 border-0 font-bold px-2 py-0.5">
            <Shield className="w-3.5 h-3.5 mr-1" /> Bronze
          </Badge>
        );
      default:
        return (
          <Badge className="bg-slate-100 text-slate-500 border-0 font-bold px-2 py-0.5">
            <AlertTriangle className="w-3.5 h-3.5 mr-1" /> Iniciante
          </Badge>
        );
    }
  };

  if (loading)
    return (
      <div className="flex justify-center items-center py-32">
        <Loader2 className="w-10 h-10 animate-spin text-[#BF4B24]" />
      </div>
    );

  if (selectedProfile) {
    const inProgressCount = profileBookings.filter(
      (b) => b.status === "in_progress",
    ).length;

    const filteredBookings = profileBookings.filter((b) => {
      if (bookingStatusFilter !== "all" && b.status !== bookingStatusFilter) {
        return false;
      }
      const bDate = new Date(b.start_time);
      if (bookingFilter === "30")
        return differenceInDays(new Date(), bDate) <= 30;
      if (bookingFilter === "90")
        return differenceInDays(new Date(), bDate) <= 90;
      if (bookingFilter === "custom") {
        const start = customStartDate
          ? new Date(`${customStartDate}T00:00:00`)
          : new Date(0);
        const end = customEndDate
          ? new Date(`${customEndDate}T23:59:59`)
          : new Date();
        return bDate >= start && bDate <= end;
      }
      return true;
    });

    const filteredTransactions = profileTransactions.filter((tx) => {
      const meta = parseTransactionMeta(tx);
      if (txFilter === "in") return meta.isCreditTx;
      if (txFilter === "out") return !meta.isCreditTx;
      if (txFilter === "refund") return meta.kind === "refund";
      return true;
    });

    const averageTicket =
      selectedProfile.bookingsCount > 0
        ? selectedProfile.ltv / selectedProfile.bookingsCount
        : 0;
    const cancelDenominator =
      selectedProfile.bookingsCount + selectedProfile.canceledCount;
    const cancelRate =
      cancelDenominator > 0
        ? (selectedProfile.canceledCount / cancelDenominator) * 100
        : 0;

    return (
      <div className="absolute inset-0 bg-slate-50 z-20 flex flex-col animate-in fade-in zoom-in-95 duration-200 overflow-y-auto">
        <div className="bg-white border-b border-slate-200 px-8 py-5 flex items-center justify-between sticky top-0 z-20 shadow-sm">
          <div className="flex items-center gap-6">
            <button
              onClick={() => setSelectedProfile(null)}
              className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-500"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-2xl font-black text-slate-900 leading-none">
                  Dossiê do Especialista
                </h2>
                {selectedProfile.status === "active" ? (
                  <Badge className="bg-emerald-100 text-emerald-800 border-0 font-bold uppercase tracking-wider text-[10px]">
                    <CheckCircle2 className="w-3 h-3 mr-1" /> Ativo
                  </Badge>
                ) : (
                  <Badge className="bg-red-100 text-red-800 border-0 font-bold uppercase tracking-wider text-[10px]">
                    <Ban className="w-3 h-3 mr-1" /> Bloqueado
                  </Badge>
                )}
                {inProgressCount > 0 && (
                  <Badge className="bg-blue-600 text-white border-0 font-bold text-[10px] inline-flex items-center gap-1.5">
                    <Activity className="w-3 h-3 animate-pulse" />
                    Em atendimento agora ({inProgressCount})
                  </Badge>
                )}
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="border-slate-200 text-red-600 hover:bg-red-50 hover:text-red-700 font-bold"
            >
              <Ban className="w-4 h-4 mr-2" /> Suspender
            </Button>
            <Button className="bg-slate-900 hover:bg-slate-800 text-white font-bold">
              <Mail className="w-4 h-4 mr-2" /> Contatar
            </Button>
          </div>
        </div>

        <div className="p-8 max-w-6xl mx-auto w-full space-y-6">
          <div className="bg-white border border-slate-200 rounded-3xl p-8 shadow-sm flex flex-col md:flex-row gap-8 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-64 h-64 bg-[#BF4B24]/5 rounded-full blur-3xl -mr-10 -mt-10 pointer-events-none"></div>

            <div className="w-32 h-32 rounded-full bg-slate-100 border-4 border-white shadow-lg overflow-hidden shrink-0 mx-auto md:mx-0">
              <img
                src={selectedProfile.avatar_url || "/placeholder.jpg"}
                alt={selectedProfile.full_name}
                className="w-full h-full object-cover"
              />
            </div>

            <div className="flex-1 z-10">
              <div className="flex flex-col md:flex-row md:items-center gap-4 mb-2">
                <h1 className="text-3xl font-black text-slate-900 text-center md:text-left">
                  {selectedProfile.full_name}
                </h1>
                <div className="flex items-center justify-center md:justify-start gap-2">
                  {getTierBadge(selectedProfile.tier)}
                  <Badge
                    variant="outline"
                    className="text-slate-600 border-slate-200 bg-slate-50 font-bold"
                  >
                    {selectedProfile.council} {selectedProfile.council_number}
                  </Badge>
                </div>
              </div>
              <p className="text-lg font-bold text-slate-500 mb-6 text-center md:text-left">
                {selectedProfile.specialty}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="flex flex-col p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                    <IdCard className="w-3 h-3" /> CPF
                  </span>
                  <span className="text-sm font-bold text-slate-700">
                    {selectedProfile.cpf}
                  </span>
                </div>
                <div className="flex flex-col p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                    <Phone className="w-3 h-3" /> Telefone
                  </span>
                  <span className="text-sm font-bold text-slate-700">
                    {selectedProfile.phone}
                  </span>
                </div>
                <div className="flex flex-col p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                    <Cake className="w-3 h-3" /> Nascimento
                  </span>
                  <span className="text-sm font-bold text-slate-700">
                    {selectedProfile.birth_date
                      ? format(
                          parseISO(selectedProfile.birth_date),
                          "dd/MM/yyyy",
                        )
                      : "Não informado"}
                  </span>
                </div>
                <div className="flex flex-col p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                    <CalendarClock className="w-3 h-3" /> Cadastro
                  </span>
                  <span className="text-sm font-bold text-slate-700">
                    {formatSafeDateTime(
                      selectedProfile.created_at,
                      "dd/MM/yyyy",
                    )}
                  </span>
                </div>
                <div className="flex flex-col p-3 rounded-xl bg-slate-50 border border-slate-100 sm:col-span-2">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                    <Mail className="w-3 h-3" /> E-mail de Contato
                  </span>
                  <span className="text-sm font-bold text-slate-700">
                    {selectedProfile.email}
                  </span>
                </div>
                <div className="flex flex-col p-3 rounded-xl bg-slate-50 border border-slate-100 sm:col-span-2">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                    <MapPin className="w-3 h-3" /> Endereço Residencial
                  </span>
                  <span
                    className="text-sm font-bold text-slate-700 line-clamp-1"
                    title={selectedProfile.address}
                  >
                    {selectedProfile.address}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 tabular-nums">
            <div className="bg-[#BF4B24] rounded-3xl p-6 text-white shadow-lg relative overflow-hidden group md:col-span-6 lg:col-span-5">
              <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full blur-2xl transition-transform group-hover:scale-150"></div>
              <div className="relative z-10 flex flex-col justify-between h-full gap-6">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-bold text-white/70 uppercase tracking-wider flex items-center gap-2">
                      <CreditCard className="w-4 h-4" /> Banco de Horas Total
                    </p>
                    <Badge className="bg-white/10 text-white border-0 text-[10px]">
                      {selectedProfile.plan}
                    </Badge>
                  </div>
                  <h3 className="text-5xl font-black mb-4">
                    {selectedProfile.walletBalance}{" "}
                    <span className="text-xl font-bold">CR</span>
                  </h3>

                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className="bg-white/20 text-white border-0 flex items-center gap-1 px-2.5 py-1 text-[10px] shadow-sm">
                      <Shield className="w-3 h-3" /> Basic:{" "}
                      {selectedProfile.walletBalances.start}h
                    </Badge>
                    <Badge className="bg-white/20 text-white border-0 flex items-center gap-1 px-2.5 py-1 text-[10px] shadow-sm">
                      <Star className="w-3 h-3 text-purple-200" /> VIP:{" "}
                      {selectedProfile.walletBalances.vip}h
                    </Badge>
                    <Badge className="bg-white/20 text-white border-0 flex items-center gap-1 px-2.5 py-1 text-[10px] shadow-sm">
                      <Crown className="w-3 h-3 text-amber-200" /> Premium:{" "}
                      {selectedProfile.walletBalances.master}h
                    </Badge>
                  </div>
                </div>

                <Button
                  onClick={() => setCreditModalOpen(true)}
                  className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold h-12 rounded-xl shadow-md border border-slate-700"
                >
                  <PlusCircle className="w-4 h-4 mr-2" /> Injetar Créditos
                </Button>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm md:col-span-6 lg:col-span-7 grid grid-cols-2 gap-4">
              <div className="col-span-2 flex flex-col justify-center bg-slate-50 rounded-2xl p-5 border border-slate-100">
                <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-2">
                  <Wallet className="w-4 h-4" /> LTV (Receita Gerada)
                </p>
                <h3 className="text-3xl font-black text-slate-900 mb-1">
                  <span className="text-base text-emerald-500 font-bold mr-1">
                    R$
                  </span>
                  {selectedProfile.ltv.toLocaleString("pt-BR", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </h3>
              </div>

              <div className="flex flex-col justify-center bg-slate-50 rounded-2xl p-5 border border-slate-100">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                  Locações Realizadas
                </p>
                <h3 className="text-2xl font-black text-slate-900">
                  {selectedProfile.bookingsCount}
                </h3>
                <p className="text-xs font-medium text-slate-500 mt-1">
                  Ticket Médio: R$ {averageTicket.toFixed(2).replace(".", ",")}
                </p>
              </div>

              <div className="flex flex-col justify-center bg-slate-50 rounded-2xl p-5 border border-slate-100">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                  Taxa de Cancelamento Real
                </p>
                <h3 className="text-2xl font-black text-slate-900">
                  {cancelRate.toFixed(1)}%
                </h3>
                <p className="text-xs font-medium text-slate-500 mt-1">
                  {selectedProfile.canceledCount} cancelada(s)
                  {selectedProfile.unpaidCount > 0
                    ? ` • ${selectedProfile.unpaidCount} pag. não efetuado(s)`
                    : ""}
                </p>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-3xl shadow-sm overflow-hidden">
            <div className="flex border-b border-slate-100">
              <button
                onClick={() => setDossierTab("bookings")}
                className={`flex-1 py-4 text-sm font-bold transition-all border-b-2 ${dossierTab === "bookings" ? "border-[#BF4B24] text-[#BF4B24] bg-orange-50/30" : "border-transparent text-slate-500 hover:bg-slate-50"}`}
              >
                Histórico de Reservas ({profileBookings.length})
              </button>
              <button
                onClick={() => setDossierTab("transactions")}
                className={`flex-1 py-4 text-sm font-bold transition-all border-b-2 ${dossierTab === "transactions" ? "border-[#BF4B24] text-[#BF4B24] bg-orange-50/30" : "border-transparent text-slate-500 hover:bg-slate-50"}`}
              >
                Extrato Financeiro ({profileTransactions.length})
              </button>
            </div>

            {profileLoading ? (
              <div className="flex justify-center py-20">
                <Loader2 className="w-8 h-8 animate-spin text-[#BF4B24]" />
              </div>
            ) : dossierTab === "bookings" ? (
              <div className="p-6">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between mb-6 gap-4 border-b border-slate-100 pb-6">
                  <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                    <TrendingUp className="w-5 h-5 text-[#BF4B24]" /> Reservas
                    do Profissional
                  </h3>

                  <div className="flex flex-wrap items-center gap-3">
                    <select
                      value={bookingStatusFilter}
                      onChange={(e) => setBookingStatusFilter(e.target.value)}
                      className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-bold text-slate-700 outline-none"
                    >
                      <option value="all">Todos os status</option>
                      <option value="confirmed">Confirmadas</option>
                      <option value="in_progress">Em andamento</option>
                      <option value="completed">Concluídas</option>
                      <option value="pending_payment">
                        Pagamento pendente
                      </option>
                      <option value="payment_expired">
                        Pagamento não efetuado
                      </option>
                      <option value="payment_failed">Pagamento recusado</option>
                      <option value="cancelled">Canceladas</option>
                    </select>

                    <select
                      value={bookingFilter}
                      onChange={(e) => setBookingFilter(e.target.value as any)}
                      className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-bold text-slate-700 outline-none"
                    >
                      <option value="all">Todo o Período</option>
                      <option value="30">Últimos 30 Dias</option>
                      <option value="90">Últimos 90 Dias</option>
                      <option value="custom">Personalizado</option>
                    </select>

                    {bookingFilter === "custom" && (
                      <div className="flex items-center gap-2">
                        <Input
                          type="date"
                          value={customStartDate}
                          onChange={(e) => setCustomStartDate(e.target.value)}
                          className="h-10 w-36 rounded-xl border-slate-200 bg-slate-50 text-sm"
                        />
                        <span className="text-slate-400 font-medium">até</span>
                        <Input
                          type="date"
                          value={customEndDate}
                          onChange={(e) => setCustomEndDate(e.target.value)}
                          className="h-10 w-36 rounded-xl border-slate-200 bg-slate-50 text-sm"
                        />
                      </div>
                    )}

                    <Button
                      onClick={() => exportBookings(filteredBookings)}
                      variant="outline"
                      className="h-10 border-slate-200 text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200 font-bold"
                    >
                      <FileSpreadsheet className="w-4 h-4 mr-2" /> Exportar
                      (CSV)
                    </Button>
                  </div>
                </div>

                {filteredBookings.length === 0 ? (
                  <div className="text-center py-10 bg-slate-50 rounded-2xl border border-slate-100 border-dashed">
                    <CalendarIcon className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                    <p className="text-slate-500 font-medium">
                      Nenhuma reserva encontrada para este filtro.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 max-h-[560px] overflow-y-auto pr-2 tabular-nums">
                    {filteredBookings.map((b) => {
                      const slotUnits =
                        b.start_time && b.end_time
                          ? calculateSlotUnits(b.start_time, b.end_time)
                          : 1;
                      const valBrl = resolveBookingBrlValue(b);
                      const isInactive = INACTIVE_STATUSES.includes(b.status);

                      return (
                        <div
                          key={b.id}
                          className={`p-4 rounded-2xl border transition-colors ${
                            b.status === "in_progress"
                              ? "border-blue-300 bg-blue-50/30"
                              : "border-slate-100 hover:border-slate-200 hover:bg-slate-50/60"
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="flex items-start gap-4">
                              <div className="w-12 h-12 rounded-xl bg-slate-200 overflow-hidden shrink-0">
                                <img
                                  src={b.rooms?.image_url || "/placeholder.jpg"}
                                  alt={b.rooms?.name || "Sala"}
                                  className="w-full h-full object-cover"
                                />
                              </div>
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <p className="font-bold text-slate-900">
                                    {b.rooms?.name || "Sala Removida"}
                                  </p>
                                  <span className="text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded">
                                    {formatTierDisplay(b.rooms?.tier)}
                                  </span>
                                </div>

                                <p className="text-xs font-bold text-slate-700 mt-1">
                                  {formatSafeDateTime(
                                    b.start_time,
                                    "dd/MM/yyyy",
                                  )}{" "}
                                  • {formatSafeDateTime(b.start_time, "HH:mm")}{" "}
                                  às {formatSafeDateTime(b.end_time, "HH:mm")}
                                </p>

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium text-slate-400 mt-1">
                                  <span className="inline-flex items-center gap-1">
                                    <Clock className="w-3 h-3" />
                                    Reservada em{" "}
                                    {formatSafeDateTime(
                                      b.created_at,
                                      "dd/MM/yyyy 'às' HH:mm",
                                    )}
                                  </span>
                                  {b.checkin_time && (
                                    <span className="inline-flex items-center gap-1 text-blue-700 font-bold">
                                      <LogIn className="w-3 h-3" />
                                      Check-in:{" "}
                                      {formatSafeDateTime(
                                        b.checkin_time,
                                        "HH:mm",
                                      )}
                                    </span>
                                  )}
                                  {b.checkout_time && (
                                    <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                                      <LogOut className="w-3 h-3" />
                                      Check-out:{" "}
                                      {formatSafeDateTime(
                                        b.checkout_time,
                                        "HH:mm",
                                      )}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="text-left sm:text-right shrink-0">
                              <p className="font-black text-emerald-600 mb-1">
                                {slotUnits}h{" "}
                                <span className="text-xs text-slate-400 font-semibold">
                                  / R$ {valBrl.toFixed(2).replace(".", ",")}
                                </span>
                              </p>
                              {getBookingStatusBadge(b.status)}
                            </div>
                          </div>

                          {(isInactive || b.cancelled_at) && (
                            <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-red-900 bg-red-50/70 border border-red-200/70 rounded-xl px-3 py-2">
                              <span className="font-bold inline-flex items-center gap-1 text-red-700">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                {b.status === "cancelled"
                                  ? "Cancelamento"
                                  : "Não efetivado"}
                                :
                              </span>
                              <span>
                                <strong>
                                  {formatCancellationActor(
                                    b.cancelled_by_role,
                                    b.cancelled_by_name,
                                  )}
                                </strong>
                                {b.cancelled_at
                                  ? ` em ${formatSafeDateTime(b.cancelled_at, "dd/MM/yyyy 'às' HH:mm:ss")}`
                                  : ""}
                              </span>
                              {b.cancellation_origin && (
                                <span className="text-red-800/80">
                                  •{" "}
                                  {formatCancellationOrigin(
                                    b.cancellation_origin,
                                  )}
                                </span>
                              )}
                              {b.cancellation_reason && (
                                <span className="w-full text-red-900/90 mt-0.5">
                                  Motivo: {b.cancellation_reason}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-6">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between mb-6 gap-4 border-b border-slate-100 pb-6">
                  <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                    <Receipt className="w-5 h-5 text-[#BF4B24]" /> Extrato
                    Detalhado da Carteira
                  </h3>

                  <div className="flex flex-wrap items-center gap-3">
                    <select
                      value={txFilter}
                      onChange={(e) => setTxFilter(e.target.value as any)}
                      className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-bold text-slate-700 outline-none"
                    >
                      <option value="all">Todas as Transações</option>
                      <option value="in">Entradas (Assinaturas/Bônus)</option>
                      <option value="out">Saídas (Usos em Reservas)</option>
                      <option value="refund">Apenas Estornos</option>
                    </select>

                    <Button
                      onClick={() => exportTransactions(filteredTransactions)}
                      variant="outline"
                      className="h-10 border-slate-200 text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200 font-bold"
                    >
                      <FileSpreadsheet className="w-4 h-4 mr-2" /> Exportar
                      (CSV)
                    </Button>
                  </div>
                </div>

                {filteredTransactions.length === 0 ? (
                  <div className="text-center py-10 bg-slate-50 rounded-2xl border border-slate-100 border-dashed">
                    <Wallet className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                    <p className="text-slate-500 font-medium">
                      Nenhuma transação encontrada.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 max-h-[560px] overflow-y-auto pr-2 tabular-nums">
                    {filteredTransactions.map((tx) => {
                      const meta = parseTransactionMeta(tx);
                      const linkedBooking = findLinkedBookingForTx(tx, meta);
                      const isExpiredBatch =
                        meta.isCreditTx &&
                        Boolean(tx.expires_at) &&
                        new Date(tx.expires_at) < new Date();

                      return (
                        <div
                          key={tx.id}
                          className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                        >
                          <div className="flex items-start gap-3.5 min-w-0 flex-1">
                            <div
                              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 border ${
                                meta.isCreditTx
                                  ? "bg-emerald-50 border-emerald-100"
                                  : "bg-orange-50/70 border-orange-100"
                              }`}
                            >
                              {renderTxIcon(meta)}
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 mb-1">
                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${meta.kindBadgeClass}`}
                                >
                                  {meta.kindLabel}
                                </span>
                                <span className="text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md">
                                  {meta.tierLabel}
                                </span>
                                {meta.paymentMethod && (
                                  <span className="text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                                    {meta.paymentMethod === "PIX" ? (
                                      <QrCode className="w-2.5 h-2.5 text-[#BF4B24]" />
                                    ) : (
                                      <CreditCard className="w-2.5 h-2.5 text-slate-600" />
                                    )}
                                    {meta.paymentMethod}
                                  </span>
                                )}
                                {meta.asaasPaymentId && (
                                  <span className="text-[10px] font-mono bg-slate-50 border border-slate-200 text-slate-500 px-1.5 py-0.5 rounded">
                                    {meta.asaasPaymentId}
                                  </span>
                                )}
                              </div>

                              <p className="font-bold text-slate-900 text-sm leading-snug">
                                {meta.cleanDescription}
                              </p>

                              <p className="text-xs font-semibold text-slate-400 mt-1">
                                {formatSafeDateTime(
                                  tx.created_at,
                                  "dd/MM/yyyy 'às' HH:mm:ss",
                                )}
                                {meta.paidBrl !== null
                                  ? ` • Pago R$ ${meta.paidBrl.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
                                  : ""}
                                {meta.hourlyRateBrl !== null
                                  ? ` (R$ ${meta.hourlyRateBrl.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}/h)`
                                  : ""}
                              </p>

                              {linkedBooking && (
                                <div className="mt-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 text-[11px] text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                                  <span className="font-bold text-slate-800 inline-flex items-center gap-1">
                                    <Building2 className="w-3 h-3 text-[#BF4B24]" />
                                    {linkedBooking.rooms?.name || "Sala"}
                                  </span>
                                  <span>
                                    Agenda:{" "}
                                    {formatSafeDateTime(
                                      linkedBooking.start_time,
                                      "dd/MM/yyyy",
                                    )}{" "}
                                    (
                                    {formatSafeDateTime(
                                      linkedBooking.start_time,
                                      "HH:mm",
                                    )}
                                    –
                                    {formatSafeDateTime(
                                      linkedBooking.end_time,
                                      "HH:mm",
                                    )}
                                    )
                                  </span>
                                  {linkedBooking.cancelled_at && (
                                    <span className="text-red-700 font-semibold">
                                      • Cancelada por{" "}
                                      {formatCancellationActor(
                                        linkedBooking.cancelled_by_role,
                                        linkedBooking.cancelled_by_name,
                                      )}{" "}
                                      em{" "}
                                      {formatSafeDateTime(
                                        linkedBooking.cancelled_at,
                                        "dd/MM 'às' HH:mm",
                                      )}
                                    </span>
                                  )}
                                </div>
                              )}

                              {meta.isCreditTx && tx.expires_at && (
                                <span
                                  className={`mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                    isExpiredBatch
                                      ? "bg-red-50 text-red-600"
                                      : "bg-amber-50 text-amber-800"
                                  }`}
                                >
                                  <Clock className="w-3 h-3" />
                                  {isExpiredBatch
                                    ? `Expirou em ${formatSafeDateTime(tx.expires_at, "dd/MM/yyyy")}`
                                    : `Válido até ${formatSafeDateTime(tx.expires_at, "dd/MM/yyyy")}`}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="text-left sm:text-right shrink-0">
                            <p
                              className={`font-black text-base ${
                                meta.isCreditTx
                                  ? "text-emerald-600"
                                  : "text-slate-900"
                              }`}
                            >
                              {meta.isCreditTx ? "+" : "-"}
                              {Math.abs(Number(tx.amount))} CR
                            </p>
                            <p className="text-[10px] font-bold text-slate-400">
                              {meta.isCreditTx ? "Entrada" : "Saída"}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {creditModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm px-4">
            <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 p-6 w-full max-w-md animate-in zoom-in-95">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-12 h-12 rounded-full bg-orange-50 flex items-center justify-center text-[#BF4B24]">
                  <CreditCard className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-slate-900">
                    Injetar Créditos
                  </h3>
                  <p className="text-sm font-medium text-slate-500">
                    Adicionar horas ao banco do profissional.
                  </p>
                </div>
              </div>

              <div className="space-y-4 mb-6">
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-xs font-bold text-slate-500 uppercase">
                    Especialista
                  </p>
                  <p className="font-bold text-slate-900">
                    {selectedProfile.full_name}
                  </p>
                </div>
                <div>
                  <label className="text-sm font-bold text-slate-700 mb-2 block">
                    Categoria do Crédito (Tier)
                  </label>
                  <select
                    value={creditTier}
                    onChange={(e) => setCreditTier(e.target.value as any)}
                    className="w-full h-14 bg-slate-50 border border-slate-200 rounded-xl px-4 font-bold text-slate-700 outline-none"
                  >
                    <option value="start">Basic (Start)</option>
                    <option value="vip">VIP</option>
                    <option value="master">Premium (Master)</option>
                  </select>
                </div>
                <div>
                  <label className="text-sm font-bold text-slate-700 mb-2 block">
                    Quantidade de Horas (CR)
                  </label>
                  <Input
                    type="number"
                    placeholder="Ex: 10"
                    value={creditAmount}
                    onChange={(e) => setCreditAmount(e.target.value)}
                    className="h-14 font-black text-lg bg-slate-50 border-slate-200"
                  />
                  <p className="text-xs font-medium text-slate-400 mt-2">
                    Os créditos injetados expirarão automaticamente em 30 dias.
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                <Button
                  variant="outline"
                  onClick={() => setCreditModalOpen(false)}
                  className="flex-1 h-12 font-bold border-slate-200 text-slate-600"
                >
                  Cancelar
                </Button>
                <Button
                  disabled={!creditAmount || actionLoading}
                  onClick={handleAddCredits}
                  className="flex-1 h-12 bg-[#BF4B24] hover:bg-[#9A3C1D] text-white font-bold shadow-lg"
                >
                  {actionLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    "Confirmar Injeção"
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-4 lg:p-8 animate-in fade-in duration-500 w-full pb-32 font-sans">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <Stethoscope className="w-8 h-8 text-[#BF4B24]" />
            Especialistas (Profissionais)
          </h1>
          <p className="text-sm text-slate-500 font-medium mt-1">
            Gestão da base de usuários, planos, LTV e carteira virtual.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8 tabular-nums">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-blue-50 flex items-center justify-center text-blue-600 shrink-0">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">
              Total Cadastrados
            </p>
            <h3 className="text-2xl font-black text-slate-900">
              {specialists.length}
            </h3>
          </div>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-emerald-50 flex items-center justify-center text-emerald-600 shrink-0">
            <TrendingUp className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">
              Ativos (Este Mês)
            </p>
            <h3 className="text-2xl font-black text-slate-900">
              {activeThisMonth}
            </h3>
          </div>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-orange-50 flex items-center justify-center text-[#BF4B24] shrink-0">
            <Wallet className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">
              LTV Global (Base)
            </p>
            <h3 className="text-2xl font-black text-slate-900">
              R${" "}
              {totalLTV >= 1000
                ? (totalLTV / 1000).toFixed(1) + "k"
                : totalLTV.toLocaleString("pt-BR", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
            </h3>
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-50/50">
          <div className="flex items-center gap-3 w-full md:w-auto">
            <select
              value={councilFilter}
              onChange={(e) => setCouncilFilter(e.target.value)}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 outline-none min-w-[160px]"
            >
              <option value="all">Todos os Conselhos</option>
              <option value="CRM">CRM (Medicina)</option>
              <option value="CRP">CRP (Psicologia)</option>
              <option value="CRO">CRO (Odontologia)</option>
              <option value="CREFITO">CREFITO (Fisio)</option>
            </select>
          </div>

          <div className="relative w-full md:w-96">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <Input
              placeholder="Buscar por nome, email ou conselho..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-10 pl-9 rounded-xl border-slate-200 bg-white font-medium w-full"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm whitespace-nowrap tabular-nums">
            <thead className="bg-white text-slate-400 font-bold text-[10px] uppercase tracking-wider border-b border-slate-100">
              <tr>
                <th className="px-6 py-4">Profissional & Contato</th>
                <th className="px-6 py-4">Registro & Categoria</th>
                <th className="px-6 py-4">Plano & Carteira</th>
                <th className="px-6 py-4 text-center">Nível (Tier)</th>
                <th className="px-6 py-4 text-right">LTV (Gerado)</th>
                <th className="px-6 py-4 text-center">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50 bg-white">
              {filteredSpecialists.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-12 text-center text-slate-500 font-medium"
                  >
                    Nenhum profissional encontrado com os filtros atuais.
                  </td>
                </tr>
              ) : (
                filteredSpecialists.map((spec) => (
                  <tr
                    key={spec.id}
                    className="hover:bg-slate-50/80 transition-colors group"
                  >
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-slate-200 overflow-hidden border border-slate-200 shrink-0">
                          <img
                            src={spec.avatar_url || "/placeholder.jpg"}
                            alt={spec.full_name}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div>
                          <p className="font-black text-slate-900">
                            {spec.full_name}
                          </p>
                          <p className="text-[10px] font-bold text-slate-500 mt-0.5">
                            {spec.email}
                          </p>
                          <p className="text-[10px] font-bold text-slate-400">
                            {spec.phone}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <p className="font-bold text-slate-700">
                        {spec.council} {spec.council_number}
                      </p>
                      <p className="text-[10px] font-bold text-slate-400 uppercase mt-0.5">
                        {spec.specialty}
                      </p>
                    </td>
                    <td className="px-6 py-4">
                      <p className="font-bold text-slate-900">{spec.plan}</p>
                      <p className="text-[10px] font-bold text-emerald-600 mt-0.5">
                        Saldo: {spec.walletBalance} CR
                      </p>
                    </td>
                    <td className="px-6 py-4 text-center">
                      {getTierBadge(spec.tier)}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <p className="font-black text-slate-900">
                        R${" "}
                        {spec.ltv.toLocaleString("pt-BR", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </p>
                      <p className="text-[10px] font-bold text-slate-400 mt-0.5">
                        {spec.bookingsCount} locações
                      </p>
                    </td>
                    <td className="px-6 py-4 text-center">
                      <Button
                        onClick={() => handleOpenProfile(spec)}
                        variant="ghost"
                        className="h-8 bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900 font-bold px-3 rounded-lg"
                      >
                        Visualizar
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
