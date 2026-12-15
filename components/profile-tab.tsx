"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import { computeWalletBalancesFIFO } from "@/utils/wallet-ledger";
import { useToast } from "@/hooks/use-toast";
import { format, parseISO, differenceInDays, addDays } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useMobileBack } from "@/hooks/use-mobile-back";

import {
  User,
  MapPin,
  Camera,
  Save,
  Loader2,
  Search,
  AlertCircle,
  Wallet,
  ChevronRight,
  LogOut,
  HelpCircle,
  ArrowLeft,
  FileText,
  PlusCircle,
  History,
  ArrowDownRight,
  ArrowUpRight,
  Receipt,
  Shield,
  Star,
  Crown,
  Gem,
  Gift,
  Clock,
  Mail,
  XCircle,
  ArrowRightLeft,
  Info,
  X,
  CalendarDays,
  Trophy,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  QrCode,
  CreditCard,
  RotateCcw,
  Sparkles,
  Building2,
} from "lucide-react";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";

type ViewState = "overview" | "edit" | "wallet";
type ExtractFilter = "all" | "in" | "usage" | "refund";

interface PendingTransfer {
  id: string;
  receiver_email: string;
  amount: number;
  tier: "start" | "vip" | "master";
  created_at: string;
}

interface Transaction {
  id: string;
  amount: number;
  type: string;
  tier: string;
  description: string;
  created_at: string;
  expires_at?: string | null;
}

interface LinkedBookingRef {
  id: string;
  room_name: string;
  created_at: string;
  start_time: string;
  end_time: string;
  status: string;
  cancelled_at: string | null;
  cancelled_by_role: string | null;
  cancellation_origin: string | null;
  cancellation_reason: string | null;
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

const isCredit = (type: string, amount: number) => {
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
    ].includes(type || "")
  );
};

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

function formatTierDisplay(tier?: string | null): string {
  const t = String(tier || "start")
    .toLowerCase()
    .trim();
  if (t.includes("master") || t.includes("premium")) return "Premium";
  if (t.includes("vip")) return "VIP";
  return "Basic";
}

function formatCancellationActorForUser(role?: string | null): string {
  if (role === "specialist") return "Você";
  if (role === "admin") return "Administração Fusion";
  if (role === "host") return "Anfitrião";
  if (role === "system") return "Sistema (Automático)";
  return "Não registrado";
}

function formatCancellationOrigin(origin?: string | null): string {
  switch (origin) {
    case "admin_panel":
      return "Painel Administrativo";
    case "specialist_app":
      return "App do Profissional";
    case "host_panel":
      return "Painel do Anfitrião";
    case "asaas_refund":
      return "Estorno de pagamento";
    default:
      return origin || "Não informada";
  }
}

function parseTransactionMeta(tx: Transaction): ParsedTransactionMeta {
  const rawDesc = String(tx.description || "").trim();
  const descLower = rawDesc.toLowerCase();
  const typeLower = String(tx.type || "")
    .toLowerCase()
    .trim();
  const amount = Number(tx.amount || 0);
  const credit = isCredit(typeLower, amount);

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
    : "bg-zinc-100 text-zinc-700";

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
      cleanDescription || (credit ? "Crédito na carteira" : "Uso em reserva"),
    paymentMethod,
    paidBrl,
    hourlyRateBrl,
    asaasPaymentId,
    bookingRefPrefix,
    tierLabel: formatTierDisplay(tx.tier),
    isCreditTx: credit,
  };
}

const isValidCPF = (cpf: string) => {
  cpf = cpf.replace(/[^\d]+/g, "");
  if (cpf.length !== 11 || !!cpf.match(/(\d)\1{10}/)) return false;
  let sum = 0,
    rest;
  for (let i = 1; i <= 9; i++)
    sum = sum + parseInt(cpf.substring(i - 1, i)) * (11 - i);
  rest = (sum * 10) % 11;
  if (rest === 10 || rest === 11) rest = 0;
  if (rest !== parseInt(cpf.substring(9, 10))) return false;
  sum = 0;
  for (let i = 1; i <= 10; i++)
    sum = sum + parseInt(cpf.substring(i - 1, i)) * (12 - i);
  rest = (sum * 10) % 11;
  if (rest === 10 || rest === 11) rest = 0;
  if (rest !== parseInt(cpf.substring(10, 11))) return false;
  return true;
};

const getTierInfo = (bookingsCount: number, isProfileComplete: boolean) => {
  if (!isProfileComplete) {
    return {
      name: "Iniciante",
      current: bookingsCount,
      next: 1,
      percent: 0,
      color: "text-zinc-600",
      bg: "bg-zinc-100",
      bar: "bg-zinc-300",
      icon: AlertCircle,
      message: "Complete seu cadastro para habilitar a plataforma.",
      reward: "Habilita reservas no aplicativo",
      isMax: false,
    };
  }
  if (bookingsCount < 10)
    return {
      name: "Bronze",
      current: bookingsCount,
      next: 10,
      percent: (bookingsCount / 10) * 100,
      color: "text-orange-700",
      bg: "bg-orange-100",
      bar: "bg-orange-500",
      icon: Shield,
      message: `Faltam ${10 - bookingsCount} reservas para o Nível Prata`,
      reward: "Desbloqueia 5% de desconto avulso",
      isMax: false,
    };
  if (bookingsCount < 30)
    return {
      name: "Prata",
      current: bookingsCount,
      next: 30,
      percent: (bookingsCount / 30) * 100,
      color: "text-zinc-700",
      bg: "bg-zinc-200",
      bar: "bg-zinc-400",
      icon: Star,
      message: `Faltam ${30 - bookingsCount} reservas para o Nível Ouro`,
      reward: "Prioridade máxima nas buscas",
      isMax: false,
    };
  if (bookingsCount < 100)
    return {
      name: "Ouro",
      current: bookingsCount,
      next: 100,
      percent: (bookingsCount / 100) * 100,
      color: "text-amber-700",
      bg: "bg-amber-100",
      bar: "bg-amber-500",
      icon: Crown,
      message: `Faltam ${100 - bookingsCount} reservas para o Nível Diamante`,
      reward: "Acesso antecipado e Suporte VIP",
      isMax: false,
    };
  return {
    name: "Diamante",
    current: bookingsCount,
    next: bookingsCount,
    percent: 100,
    color: "text-zinc-900",
    bg: "bg-zinc-200",
    bar: "bg-zinc-800",
    icon: Gem,
    message: "Você alcançou o nível máximo da plataforma!",
    reward: "Você possui todos os benefícios exclusivos",
    isMax: true,
  };
};

const RequiredAsterisk = () => (
  <span className="text-red-500 ml-1 font-black">*</span>
);

export function ProfileTab() {
  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const { toast } = useToast();

  const [view, setView] = useState<ViewState>("overview");
  const [extractFilter, setExtractFilter] = useState<ExtractFilter>("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cepLoading, setCepLoading] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [userBookingsForRef, setUserBookingsForRef] = useState<
    LinkedBookingRef[]
  >([]);
  const [loadingWallet, setLoadingWallet] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [bookingsCount, setBookingsCount] = useState(0);

  const [activeSub, setActiveSub] = useState<any>(null);
  const [cancelingSub, setCancelingSub] = useState(false);

  const [walletBalances, setWalletBalances] = useState({
    start: 0,
    vip: 0,
    master: 0,
  });

  const [pendingTransfers, setPendingTransfers] = useState<PendingTransfer[]>(
    [],
  );
  const [isGiftModalOpen, setIsGiftModalOpen] = useState(false);
  const [isHowItWorksOpen, setIsHowItWorksOpen] = useState(false);
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const [selectedTx, setSelectedTx] = useState<Transaction | null>(null);

  const [giftEmail, setGiftEmail] = useState("");
  const [giftAmount, setGiftAmount] = useState("");
  const [giftTier, setGiftTier] = useState<"start" | "vip" | "master">("start");

  const [formData, setFormData] = useState({
    full_name: "",
    email: "",
    cpf: "",
    birth_date: "",
    phone: "",
    specialty: "",
    council: "CRM",
    council_number: "",
    avatar_url: "",
    cep: "",
    address_street: "",
    address_number: "",
    address_complement: "",
    address_neighborhood: "",
    address_city: "",
    address_state: "",
  });

  const isProfileComplete = Boolean(
    formData.full_name &&
    formData.cpf &&
    formData.birth_date &&
    formData.address_street &&
    formData.address_number,
  );

  useMobileBack(
    view !== "overview",
    () => setView("overview"),
    "perfil-interno",
  );

  useEffect(() => {
    async function loadProfile() {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return router.push("/login");

        const { data, error } = await supabase
          .from("profiles")
          .select("*")
          .eq("id", user.id)
          .single();
        if (error) throw error;

        const { data: subData } = await supabase
          .from("subscriptions")
          .select("*")
          .eq("user_id", user.id)
          .in("status", ["ACTIVE", "active"])
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        setActiveSub(subData);

        const { count } = await supabase
          .from("bookings")
          .select("*", { count: "exact", head: true })
          .eq("user_id", user.id)
          .eq("status", "completed");

        setBookingsCount(count || 0);

        if (data) {
          let displayBirthDate = "";
          if (data.birth_date) {
            const [y, m, d] = data.birth_date.split("-");
            if (y && m && d) displayBirthDate = `${d}/${m}/${y}`;
          }

          setFormData({
            full_name: data.full_name || "",
            email: user.email || "",
            cpf: data.cpf || "",
            birth_date: displayBirthDate,
            phone: data.phone || "",
            specialty: data.specialty || "",
            council: data.council || "CRM",
            council_number: data.council_number || "",
            avatar_url: data.avatar_url || "",
            cep: data.cep || "",
            address_street: data.address_street || "",
            address_number: data.address_number || "",
            address_complement: data.address_complement || "",
            address_neighborhood: data.address_neighborhood || "",
            address_city: data.address_city || "",
            address_state: data.address_state || "",
          });
        }
      } catch (error) {
        console.error("Erro ao carregar perfil:", error);
      } finally {
        setLoading(false);
      }
    }
    loadProfile();
  }, [supabase, router]);

  useEffect(() => {
    if (view === "wallet" || view === "overview") fetchTransactions();
  }, [view]);

  async function fetchTransactions() {
    setLoadingWallet(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;

      const [txRes, pendingRes, bookingsRes] = await Promise.all([
        supabase
          .from("wallet_transactions")
          .select("id, amount, created_at, description, type, tier, expires_at")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("credit_transfers")
          .select("*")
          .eq("sender_id", user.id)
          .eq("status", "pending")
          .order("created_at", { ascending: false }),
        supabase
          .from("bookings")
          .select(
            "id, created_at, start_time, end_time, status, cancelled_at, cancelled_by_role, cancellation_origin, cancellation_reason, rooms ( name )",
          )
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(120),
      ]);

      if (txRes.error) throw txRes.error;
      const txList = (txRes.data || []) as Transaction[];
      setTransactions(txList);

      const fifo = computeWalletBalancesFIFO(txList);
      setWalletBalances({
        start: fifo.start,
        vip: fifo.vip,
        master: fifo.master,
      });

      if (pendingRes.data) setPendingTransfers(pendingRes.data);

      if (bookingsRes.data) {
        const mappedRefs: LinkedBookingRef[] = bookingsRes.data.map(
          (b: any) => {
            const roomObj = Array.isArray(b.rooms) ? b.rooms[0] : b.rooms;
            return {
              id: b.id,
              room_name: roomObj?.name || "Consultório Fusion",
              created_at: b.created_at,
              start_time: b.start_time,
              end_time: b.end_time,
              status: b.status,
              cancelled_at: b.cancelled_at || null,
              cancelled_by_role: b.cancelled_by_role || null,
              cancellation_origin: b.cancellation_origin || null,
              cancellation_reason: b.cancellation_reason || null,
            };
          },
        );
        setUserBookingsForRef(mappedRefs);
      }
    } catch (err) {
      console.error("Erro ao buscar transações:", err);
    } finally {
      setLoadingWallet(false);
    }
  }

  const findLinkedBookingForTx = (
    tx: Transaction,
    meta: ParsedTransactionMeta,
  ): LinkedBookingRef | null => {
    if (userBookingsForRef.length === 0) return null;

    if (meta.bookingRefPrefix) {
      const exact = userBookingsForRef.find((b) =>
        b.id.toLowerCase().startsWith(meta.bookingRefPrefix!),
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
      const matchCancelled = userBookingsForRef.find((b) => {
        if (b.status !== "cancelled") return false;
        const nameMatch = descLower.includes(b.room_name.toLowerCase());
        if (!nameMatch) return false;
        if (b.cancelled_at) {
          return (
            Math.abs(new Date(b.cancelled_at).getTime() - txMs) <= 3 * 60 * 1000
          );
        }
        return false;
      });
      if (matchCancelled) return matchCancelled;
    }

    const matchByCreated = userBookingsForRef.find((b) => {
      const nameMatch = descLower.includes(b.room_name.toLowerCase());
      if (!nameMatch || !b.created_at) return false;
      return Math.abs(new Date(b.created_at).getTime() - txMs) <= 3 * 60 * 1000;
    });

    return matchByCreated || null;
  };

  const handleCancelSubscription = async () => {
    if (
      !confirm(
        "Tem certeza que deseja cancelar? Você perderá os descontos no próximo mês e a renovação não ocorrerá.",
      )
    )
      return;

    setCancelingSub(true);
    try {
      const res = await fetch("/api/subscriptions/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriptionId: activeSub.asaas_subscription_id,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      toast({
        title: "Assinatura Cancelada",
        description: "Sua renovação automática foi desativada com sucesso.",
      });
      setActiveSub(null);
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Erro",
        description: err.message,
      });
    } finally {
      setCancelingSub(false);
    }
  };

  const allExpiringCredits = useMemo(() => {
    const activeCredits = transactions.filter((tx) => {
      const isCred = isCredit(tx.type, Number(tx.amount));
      if (!isCred || !tx.expires_at) return false;
      const expDate = parseISO(tx.expires_at);
      return expDate >= new Date();
    });

    return activeCredits.sort(
      (a, b) =>
        new Date(a.expires_at!).getTime() - new Date(b.expires_at!).getTime(),
    );
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    return transactions.filter((tx) => {
      const meta = parseTransactionMeta(tx);
      if (extractFilter === "in") return meta.isCreditTx;
      if (extractFilter === "usage") return !meta.isCreditTx;
      if (extractFilter === "refund") return meta.kind === "refund";
      return true;
    });
  }, [transactions, extractFilter]);

  const handleSendGift = async () => {
    if (!giftEmail || !giftAmount || Number(giftAmount) <= 0) {
      return toast({
        variant: "destructive",
        title: "Preencha todos os campos corretamente.",
      });
    }

    if (Number(giftAmount) > walletBalances[giftTier]) {
      return toast({
        variant: "destructive",
        title: "Saldo insuficiente nesta categoria.",
      });
    }

    setActionLoading(true);
    try {
      const response = await fetch("/api/wallet/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receiverEmail: giftEmail.trim(),
          amount: Number(giftAmount),
          tier: giftTier,
        }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error);

      toast({
        title:
          data.status === "pending"
            ? "Convite VIP Enviado!"
            : "Presente Entregue! 🎁",
        description: data.message,
      });

      setIsGiftModalOpen(false);
      setGiftEmail("");
      setGiftAmount("");
      fetchTransactions();
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Erro na transferência",
        description: error.message,
      });
    } finally {
      setActionLoading(false);
    }
  };

  const handleRevokeGift = async (transfer: PendingTransfer) => {
    setActionLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;

      await supabase
        .from("credit_transfers")
        .update({ status: "cancelled" })
        .eq("id", transfer.id);

      await supabase.from("wallet_transactions").insert({
        user_id: user.id,
        amount: transfer.amount,
        type: "refund",
        tier: transfer.tier,
        description: `Estorno de Fusion Gift (${transfer.receiver_email})`,
      });

      toast({
        title: "Convite Revogado",
        description: "As horas retornaram para o seu saldo.",
      });
      fetchTransactions();
    } catch {
      toast({ variant: "destructive", title: "Erro ao cancelar." });
    } finally {
      setActionLoading(false);
    }
  };

  const totalBalance = Number(
    (walletBalances.start + walletBalances.vip + walletBalances.master).toFixed(
      2,
    ),
  );

  const handleLogout = async () => {
    setLoading(true);
    try {
      await supabase.auth.signOut();
      for (const key in localStorage)
        if (key.startsWith("sb-")) localStorage.removeItem(key);
      sessionStorage.clear();
      window.location.href = "/login";
    } catch {
      toast({ variant: "destructive", title: "Erro ao sair" });
      setLoading(false);
    }
  };

  const handleCpfChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let value = e.target.value.replace(/\D/g, "");
    if (value.length > 11) value = value.slice(0, 11);
    value = value.replace(/(\d{3})(\d)/, "$1.$2");
    value = value.replace(/(\d{3})(\d)/, "$1.$2");
    value = value.replace(/(\d{3})(\d{1,2})$/, "$1-$2");
    setFormData({ ...formData, cpf: value });
  };

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let value = e.target.value.replace(/\D/g, "");
    if (value.length > 8) value = value.slice(0, 8);
    if (value.length > 4)
      value = value.replace(/^(\d{2})(\d{2})(\d{1,4}).*/, "$1/$2/$3");
    else if (value.length > 2)
      value = value.replace(/^(\d{2})(\d{1,2}).*/, "$1/$2");
    setFormData({ ...formData, birth_date: value });
  };

  const handleCepChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let value = e.target.value.replace(/\D/g, "");
    if (value.length > 8) value = value.slice(0, 8);
    value = value.replace(/^(\d{5})(\d)/, "$1-$2");
    setFormData({ ...formData, cep: value });
  };

  const handleSearchCep = async () => {
    const cleanCep = formData.cep.replace(/\D/g, "");
    if (cleanCep.length !== 8)
      return toast({ variant: "destructive", title: "CEP Inválido" });

    setCepLoading(true);
    try {
      const response = await fetch(
        `https://viacep.com.br/ws/${cleanCep}/json/`,
      );
      const data = await response.json();
      if (data.erro) throw new Error("CEP não encontrado.");

      setFormData((prev) => ({
        ...prev,
        address_street: data.logradouro || "",
        address_neighborhood: data.bairro || "",
        address_city: data.localidade || "",
        address_state: data.uf || "",
      }));
      toast({ title: "Endereço encontrado!" });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Erro",
        description: error.message,
      });
    } finally {
      setCepLoading(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    try {
      setUploadingImage(true);
      if (!e.target.files || e.target.files.length === 0)
        throw new Error("Selecione uma imagem.");

      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Usuário não autenticado.");

      const file = e.target.files[0];
      const fileExt = file.name.split(".").pop();
      const fileName = `${user.id}/profile.${fileExt}`;

      const { error: uploadError } = await supabase.storage
        .from("avatars")
        .upload(fileName, file, { upsert: true, cacheControl: "3600" });

      if (uploadError) throw uploadError;

      const {
        data: { publicUrl },
      } = supabase.storage.from("avatars").getPublicUrl(fileName);

      setFormData({
        ...formData,
        avatar_url: `${publicUrl}?t=${new Date().getTime()}`,
      });
      toast({ title: "Foto atualizada!" });
    } catch {
      toast({ variant: "destructive", title: "Erro no upload" });
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();

    if (formData.cpf && !isValidCPF(formData.cpf))
      return toast({ variant: "destructive", title: "CPF Inválido" });

    let dbBirthDate = null;
    if (formData.birth_date) {
      if (formData.birth_date.length !== 10)
        return toast({ variant: "destructive", title: "Data Inválida" });
      const [d, m, y] = formData.birth_date.split("/");
      dbBirthDate = `${y}-${m}-${d}`;

      const dateObj = new Date(`${y}-${m}-${d}T00:00:00`);
      if (
        isNaN(dateObj.getTime()) ||
        dateObj.getFullYear() > new Date().getFullYear() ||
        dateObj.getFullYear() < 1900
      ) {
        return toast({ variant: "destructive", title: "Data Inválida" });
      }
    }

    setSaving(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Usuário não autenticado.");

      const { error } = await supabase
        .from("profiles")
        .update({
          full_name: formData.full_name,
          cpf: formData.cpf,
          birth_date: dbBirthDate,
          phone: formData.phone,
          specialty: formData.specialty,
          council: formData.council,
          council_number: formData.council_number,
          avatar_url: formData.avatar_url,
          cep: formData.cep,
          address_street: formData.address_street,
          address_number: formData.address_number,
          address_complement: formData.address_complement,
          address_neighborhood: formData.address_neighborhood,
          address_city: formData.address_city,
          address_state: formData.address_state,
        })
        .eq("id", user.id);

      if (error) throw error;

      toast({ title: "Perfil salvo! 🚀" });
      setView("overview");
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Erro ao salvar",
        description: error.message,
      });
    } finally {
      setSaving(false);
    }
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
          <ArrowUpRight className="w-4 h-4 text-zinc-500" />
        );
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center py-32">
        <Loader2 className="w-10 h-10 animate-spin text-[#BF4B24]" />
      </div>
    );
  }

  if (view === "wallet") {
    return (
      <div className="p-4 lg:p-8 animate-in slide-in-from-right-8 duration-300 max-w-2xl mx-auto w-full pb-32">
        <div className="mb-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setView("overview")}
              className="w-10 h-10 bg-white border border-zinc-200 rounded-full flex items-center justify-center hover:bg-zinc-50 text-zinc-600 transition-colors"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div>
              <h1 className="text-2xl font-black text-zinc-900">
                Minha Carteira
              </h1>
              <p className="text-sm text-zinc-500 font-medium">
                Extrato detalhado de créditos, usos, estornos e validades.
              </p>
            </div>
          </div>
          <Button
            onClick={() => setIsHowItWorksOpen(true)}
            variant="outline"
            className="rounded-full text-xs font-bold text-zinc-600 border-zinc-200"
          >
            <Info className="w-4 h-4 mr-1.5" /> Como funciona?
          </Button>
        </div>

        <div className="bg-zinc-900 p-6 md:p-8 rounded-3xl text-white shadow-xl relative overflow-hidden mb-8">
          <div className="absolute top-0 right-0 w-40 h-40 bg-[#BF4B24]/30 rounded-full blur-3xl -mr-10 -mt-10"></div>
          <div className="relative z-10 flex flex-col md:flex-row gap-8 justify-between">
            <div className="flex-1">
              <p className="text-sm font-bold text-zinc-400 uppercase tracking-wider mb-2 flex items-center gap-2">
                <Wallet className="w-5 h-5" /> Saldo Disponível
              </p>
              <h3 className="text-5xl font-black tracking-tight mb-5 tabular-nums">
                {totalBalance}{" "}
                <span className="text-2xl font-bold text-zinc-400 ml-1">
                  CR
                </span>
              </h3>
              <div className="flex flex-col sm:flex-row gap-3 w-full">
                <Button
                  onClick={() => {
                    window.location.hash = "search";
                    window.dispatchEvent(new HashChangeEvent("hashchange"));
                  }}
                  className="w-full sm:flex-1 h-12 px-6 rounded-xl font-black bg-[#BF4B24] hover:bg-[#9A3C1D] text-white shadow-lg text-sm"
                >
                  <PlusCircle className="w-4 h-4 mr-2" /> Comprar Pass
                </Button>
                <Button
                  onClick={() => setIsGiftModalOpen(true)}
                  className="w-full sm:flex-1 h-12 px-6 rounded-xl font-black bg-white/10 hover:bg-white/20 border border-white/10 text-white shadow-lg text-sm transition-all"
                >
                  <Gift className="w-4 h-4 mr-2 text-amber-400" /> Presentear
                </Button>
              </div>
            </div>

            <div className="bg-white/10 backdrop-blur-md rounded-xl p-5 border border-white/10 min-w-[200px] h-fit tabular-nums">
              <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mb-3">
                Saldos por Categoria
              </p>
              <div className="flex justify-between items-center mb-2.5">
                <span className="text-sm font-semibold flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-zinc-400" /> Basic
                </span>
                <span className="font-bold">{walletBalances.start}h</span>
              </div>
              <div className="flex justify-between items-center mb-2.5">
                <span className="text-sm font-semibold flex items-center gap-1.5 text-[#BF4B24]">
                  <Star className="w-4 h-4" /> VIP
                </span>
                <span className="font-bold text-[#BF4B24]">
                  {walletBalances.vip}h
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-sm font-semibold flex items-center gap-1.5 text-amber-500">
                  <Crown className="w-4 h-4" /> Premium
                </span>
                <span className="font-bold text-amber-500">
                  {walletBalances.master}h
                </span>
              </div>
            </div>
          </div>

          {allExpiringCredits.length > 0 && (
            <div className="relative z-10 mt-6 pt-5 border-t border-white/10">
              <div className="flex items-center justify-between mb-4">
                <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-400" /> Próximos a
                  Vencer
                </p>
                <button
                  onClick={() => setIsTimelineOpen(true)}
                  className="text-[10px] font-bold text-[#BF4B24] hover:text-[#9A3C1D] uppercase tracking-wider bg-[#BF4B24]/10 px-2 py-1 rounded-md transition-colors"
                >
                  Ver Todos ({allExpiringCredits.length})
                </button>
              </div>
              <div className="space-y-2">
                {allExpiringCredits.slice(0, 2).map((tx) => {
                  const meta = parseTransactionMeta(tx);
                  const daysLeft = differenceInDays(
                    parseISO(tx.expires_at!),
                    new Date(),
                  );

                  return (
                    <div
                      key={`exp-${tx.id}`}
                      onClick={() => setSelectedTx(tx)}
                      className="flex flex-col bg-white/5 hover:bg-white/10 transition-colors rounded-xl p-3 border border-white/10 cursor-pointer group"
                    >
                      <div className="flex justify-between items-start mb-2 gap-2">
                        <span className="text-xs font-bold text-zinc-300 truncate flex-1 group-hover:text-white transition-colors">
                          {meta.cleanDescription}
                        </span>
                        <Badge className="bg-white/10 text-white border-0 shadow-none text-[8px] uppercase px-1.5 py-0 shrink-0">
                          {meta.tierLabel}
                        </Badge>
                      </div>
                      <div className="flex justify-between items-end">
                        <span className="text-lg font-black text-white leading-none">
                          +{tx.amount}h
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${daysLeft <= 5 ? "bg-red-500/20 text-red-400" : "bg-amber-500/20 text-amber-400"}`}
                        >
                          {daysLeft === 0
                            ? "Expira hoje"
                            : `Expira em ${daysLeft} dias (${formatSafeDateTime(tx.expires_at, "dd/MM")})`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {pendingTransfers.length > 0 && (
          <section className="pt-2 mb-8">
            <h3 className="text-lg font-black text-zinc-900 flex items-center gap-2 mb-4">
              <Clock className="w-5 h-5 text-amber-500" /> Convites Pendentes
            </h3>
            <div className="space-y-3">
              {pendingTransfers.map((pt) => (
                <div
                  key={pt.id}
                  className="bg-white border border-zinc-200 p-4 rounded-2xl shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all hover:border-zinc-300"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center shrink-0">
                      <Mail className="w-4 h-4 text-zinc-500" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-zinc-900">
                        {pt.receiver_email}
                      </p>
                      <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mt-0.5">
                        Enviado em{" "}
                        {formatSafeDateTime(
                          pt.created_at,
                          "dd/MM/yyyy 'às' HH:mm",
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-4">
                    <div className="flex items-center gap-1.5">
                      <span className="font-black text-lg text-zinc-900">
                        {pt.amount}h
                      </span>
                      <Badge className="bg-zinc-100 text-zinc-600 border-0 shadow-none text-[9px] uppercase">
                        {formatTierDisplay(pt.tier)}
                      </Badge>
                    </div>
                    <Button
                      onClick={() => handleRevokeGift(pt)}
                      disabled={actionLoading}
                      variant="ghost"
                      className="text-xs font-bold text-red-500 hover:text-red-600 hover:bg-red-50 h-8 px-3 rounded-lg"
                    >
                      <XCircle className="w-3.5 h-3.5 mr-1" /> Revogar
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <h3 className="text-lg font-black text-zinc-900 flex items-center gap-2">
              <History className="w-5 h-5 text-[#BF4B24]" /> Extrato Detalhado
            </h3>

            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
              {[
                { id: "all", label: `Todas (${transactions.length})` },
                { id: "in", label: "Entradas" },
                { id: "usage", label: "Usos" },
                { id: "refund", label: "Estornos" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setExtractFilter(tab.id as ExtractFilter)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                    extractFilter === tab.id
                      ? "bg-zinc-900 text-white shadow-xs"
                      : "bg-white border border-zinc-200 text-zinc-600 hover:bg-zinc-50"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-white border border-zinc-200 rounded-3xl shadow-sm overflow-hidden flex flex-col">
            {loadingWallet ? (
              <div className="flex justify-center items-center py-16">
                <Loader2 className="w-8 h-8 animate-spin text-zinc-300" />
              </div>
            ) : filteredTransactions.length === 0 ? (
              <div className="text-center py-16 px-4">
                <div className="w-16 h-16 bg-zinc-50 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Receipt className="w-8 h-8 text-zinc-300" />
                </div>
                <p className="font-bold text-zinc-900">
                  Nenhuma movimentação encontrada
                </p>
                <p className="text-sm text-zinc-500 font-medium mt-1">
                  Seu extrato detalhado aparecerá aqui.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-zinc-100 tabular-nums">
                {filteredTransactions.map((tx) => {
                  const meta = parseTransactionMeta(tx);
                  const linkedBooking = findLinkedBookingForTx(tx, meta);
                  const isExpiredBatch =
                    meta.isCreditTx &&
                    Boolean(tx.expires_at) &&
                    new Date(tx.expires_at!) < new Date();
                  const daysToExpire =
                    meta.isCreditTx && tx.expires_at && !isExpiredBatch
                      ? differenceInDays(parseISO(tx.expires_at), new Date())
                      : null;

                  return (
                    <div
                      key={tx.id}
                      onClick={() => setSelectedTx(tx)}
                      className="p-5 flex items-start justify-between gap-4 hover:bg-zinc-50/90 transition-colors cursor-pointer group"
                    >
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 border ${
                            meta.isCreditTx
                              ? "bg-emerald-50/70 border-emerald-100"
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
                            <span className="text-[10px] font-bold bg-zinc-100 text-zinc-600 px-2 py-0.5 rounded-md">
                              {meta.tierLabel}
                            </span>
                            {meta.paymentMethod && (
                              <span className="text-[10px] font-bold bg-zinc-100 text-zinc-700 px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                                {meta.paymentMethod === "PIX" ? (
                                  <QrCode className="w-2.5 h-2.5 text-[#BF4B24]" />
                                ) : (
                                  <CreditCard className="w-2.5 h-2.5 text-zinc-600" />
                                )}
                                {meta.paymentMethod}
                              </span>
                            )}
                          </div>

                          <p className="text-sm font-black text-zinc-900 leading-snug group-hover:text-[#BF4B24] transition-colors">
                            {meta.cleanDescription}
                          </p>

                          <p className="text-[11px] font-semibold text-zinc-400 mt-1">
                            {formatSafeDateTime(
                              tx.created_at,
                              "dd/MM/yyyy 'às' HH:mm",
                            )}
                            {meta.paidBrl
                              ? ` • Pago R$ ${meta.paidBrl.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
                              : ""}
                            {meta.hourlyRateBrl
                              ? ` (R$ ${meta.hourlyRateBrl.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}/h)`
                              : ""}
                          </p>

                          {linkedBooking &&
                            meta.kind === "refund" &&
                            linkedBooking.cancelled_by_role && (
                              <p className="text-[11px] font-semibold text-blue-700 mt-1">
                                Cancelado por{" "}
                                {formatCancellationActorForUser(
                                  linkedBooking.cancelled_by_role,
                                )}
                                {linkedBooking.cancelled_at
                                  ? ` em ${formatSafeDateTime(linkedBooking.cancelled_at, "dd/MM 'às' HH:mm")}`
                                  : ""}
                              </p>
                            )}

                          {meta.isCreditTx && tx.expires_at && (
                            <div
                              className={`mt-2 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                isExpiredBatch
                                  ? "bg-red-50 text-red-600"
                                  : daysToExpire !== null && daysToExpire <= 7
                                    ? "bg-amber-50 text-amber-700"
                                    : "bg-zinc-100 text-zinc-600"
                              }`}
                            >
                              <Clock className="w-3 h-3" />
                              {isExpiredBatch
                                ? `Expirou em ${formatSafeDateTime(tx.expires_at, "dd/MM/yyyy")}`
                                : `Válido até ${formatSafeDateTime(tx.expires_at, "dd/MM/yyyy")}`}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="text-right">
                          <span
                            className={`text-lg font-black block leading-none ${
                              meta.isCreditTx
                                ? "text-emerald-600"
                                : "text-zinc-900"
                            }`}
                          >
                            {meta.isCreditTx ? "+" : "-"}
                            {Math.abs(Number(tx.amount))}h
                          </span>
                          <span className="text-[10px] font-bold text-zinc-400">
                            {Math.abs(Number(tx.amount)) === 1
                              ? "crédito"
                              : "créditos"}
                          </span>
                        </div>
                        <ChevronRight className="w-4 h-4 text-zinc-300 group-hover:text-[#BF4B24] transition-colors" />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <Dialog open={isTimelineOpen} onOpenChange={setIsTimelineOpen}>
          <DialogContent className="sm:max-w-md rounded-[2rem] p-6 bg-white border-0 [&>button]:hidden">
            <button
              onClick={() => setIsTimelineOpen(false)}
              className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-500 transition-colors z-50"
            >
              <X className="w-4 h-4" />
            </button>
            <DialogTitle className="sr-only">
              Timeline de Vencimentos
            </DialogTitle>
            <DialogDescription className="sr-only">
              Lista completa de todos os créditos que vão expirar.
            </DialogDescription>

            <DialogHeader className="mb-4">
              <div className="w-12 h-12 bg-amber-50 rounded-2xl flex items-center justify-center mb-4">
                <CalendarDays className="w-6 h-6 text-amber-500" />
              </div>
              <h2 className="text-xl font-black text-zinc-900">
                Seus Vencimentos
              </h2>
              <p className="text-sm font-medium text-zinc-500">
                Acompanhe a data exata de expiração dos seus créditos ativos.
              </p>
            </DialogHeader>

            <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-2">
              {allExpiringCredits.length === 0 ? (
                <p className="text-zinc-500 text-center py-6">
                  Você não possui créditos a vencer.
                </p>
              ) : (
                allExpiringCredits.map((tx) => {
                  const meta = parseTransactionMeta(tx);
                  const daysLeft = differenceInDays(
                    parseISO(tx.expires_at!),
                    new Date(),
                  );

                  return (
                    <div
                      key={`modal-exp-${tx.id}`}
                      className="flex flex-col bg-zinc-50 rounded-xl p-4 border border-zinc-100"
                    >
                      <div className="flex justify-between items-start mb-2 gap-2">
                        <span className="text-xs font-bold text-zinc-700 truncate flex-1">
                          {meta.cleanDescription}
                        </span>
                        <Badge className="bg-white text-zinc-600 border border-zinc-200 shadow-none text-[8px] uppercase px-1.5 py-0 shrink-0">
                          {meta.tierLabel}
                        </Badge>
                      </div>
                      <div className="flex justify-between items-end">
                        <span className="text-xl font-black text-zinc-900 leading-none">
                          +{tx.amount}h
                        </span>
                        <div className="text-right">
                          <span
                            className={`text-[10px] font-bold block mb-0.5 ${daysLeft <= 5 ? "text-red-500" : "text-amber-500"}`}
                          >
                            {daysLeft === 0
                              ? "Expira hoje"
                              : `Expira em ${daysLeft} dias`}
                          </span>
                          <span className="text-[10px] font-bold text-zinc-400">
                            {formatSafeDateTime(tx.expires_at, "dd/MM/yyyy")}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={isGiftModalOpen} onOpenChange={setIsGiftModalOpen}>
          <DialogContent className="sm:max-w-md rounded-[2rem] p-6 bg-white border-0 [&>button]:hidden">
            <button
              onClick={() => setIsGiftModalOpen(false)}
              className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-500 transition-colors z-50"
            >
              <X className="w-4 h-4" />
            </button>
            <DialogTitle className="sr-only">Enviar Fusion Gift</DialogTitle>
            <DialogDescription className="sr-only">
              Formulário para presentear um colega com horas.
            </DialogDescription>

            <DialogHeader className="mb-4">
              <div className="w-12 h-12 bg-orange-50 rounded-2xl flex items-center justify-center mb-4">
                <Gift className="w-6 h-6 text-[#BF4B24]" />
              </div>
              <h2 className="text-2xl font-black text-zinc-900">
                Enviar Fusion Gift
              </h2>
              <p className="text-sm font-medium text-zinc-500">
                Transfira horas não utilizadas para um colega. Se ele não tiver
                conta, enviaremos um convite VIP.
              </p>
            </DialogHeader>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-xs font-bold text-zinc-400 uppercase tracking-widest">
                  E-mail do Destinatário
                </Label>
                <Input
                  type="email"
                  placeholder="dr.colega@email.com"
                  value={giftEmail}
                  onChange={(e) => setGiftEmail(e.target.value)}
                  className="h-12 rounded-xl bg-zinc-50 border-zinc-200"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-zinc-400 uppercase tracking-widest">
                    Qtd de Horas
                  </Label>
                  <Input
                    type="number"
                    min="1"
                    placeholder="Ex: 4"
                    value={giftAmount}
                    onChange={(e) => setGiftAmount(e.target.value)}
                    className="h-12 rounded-xl bg-zinc-50 border-zinc-200 font-black text-lg"
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-zinc-400 uppercase tracking-widest">
                    Qual Pacote?
                  </Label>
                  <select
                    value={giftTier}
                    onChange={(e) => setGiftTier(e.target.value as any)}
                    className="h-12 bg-zinc-50 border border-zinc-200 rounded-xl px-3 outline-none font-bold text-zinc-700 w-full"
                  >
                    <option value="start">
                      Basic ({walletBalances.start}h)
                    </option>
                    <option value="vip">VIP ({walletBalances.vip}h)</option>
                    <option value="master">
                      Premium ({walletBalances.master}h)
                    </option>
                  </select>
                </div>
              </div>
            </div>

            <DialogFooter className="mt-6">
              <Button
                onClick={handleSendGift}
                disabled={actionLoading}
                className="w-full h-14 bg-[#BF4B24] hover:bg-[#9A3C1D] text-white font-black rounded-xl shadow-lg shadow-orange-500/20 text-base transition-all active:scale-95"
              >
                {actionLoading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  "Confirmar e Enviar"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={!!selectedTx}
          onOpenChange={(open) => !open && setSelectedTx(null)}
        >
          <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto rounded-[2rem] p-0 bg-white border-0 gap-0 [&>button]:hidden">
            <button
              onClick={() => setSelectedTx(null)}
              className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full bg-zinc-200/70 hover:bg-zinc-200 text-zinc-700 transition-colors z-50"
            >
              <X className="w-4 h-4" />
            </button>

            <DialogTitle className="sr-only">Detalhes da Transação</DialogTitle>
            <DialogDescription className="sr-only">
              Informações detalhadas sobre a movimentação da carteira.
            </DialogDescription>

            {selectedTx &&
              (() => {
                const meta = parseTransactionMeta(selectedTx);
                const linkedBooking = findLinkedBookingForTx(selectedTx, meta);
                const isTransfer =
                  meta.kind === "gift_in" || meta.kind === "gift_out";
                const isExpiredBatch =
                  meta.isCreditTx &&
                  Boolean(selectedTx.expires_at) &&
                  new Date(selectedTx.expires_at!) < new Date();

                return (
                  <div className="flex flex-col tabular-nums">
                    <div
                      className={`p-7 pb-11 flex flex-col items-center justify-center text-center ${
                        meta.isCreditTx ? "bg-emerald-50" : "bg-zinc-50"
                      }`}
                    >
                      <div
                        className={`w-14 h-14 rounded-full flex items-center justify-center mb-3 shadow-sm border ${
                          meta.isCreditTx
                            ? "bg-white border-emerald-100"
                            : "bg-white border-zinc-200"
                        }`}
                      >
                        {isTransfer ? (
                          <ArrowRightLeft className="w-7 h-7 text-amber-600" />
                        ) : meta.kind === "refund" ? (
                          <RotateCcw className="w-7 h-7 text-blue-600" />
                        ) : meta.isCreditTx ? (
                          <ArrowDownRight className="w-7 h-7 text-emerald-600" />
                        ) : (
                          <ArrowUpRight className="w-7 h-7 text-[#BF4B24]" />
                        )}
                      </div>
                      <span
                        className={`text-[10px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-full mb-2 ${meta.kindBadgeClass}`}
                      >
                        {meta.kindLabel}
                      </span>
                      <h3
                        className={`text-4xl font-black ${
                          meta.isCreditTx ? "text-emerald-600" : "text-zinc-900"
                        }`}
                      >
                        {meta.isCreditTx ? "+" : "-"}
                        {Math.abs(Number(selectedTx.amount))}h
                      </h3>
                    </div>

                    <div className="p-6 space-y-4 bg-white -mt-6 rounded-t-3xl relative z-10 shadow-[0_-10px_20px_-10px_rgba(0,0,0,0.05)] text-xs">
                      <div>
                        <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                          Descrição
                        </p>
                        <p className="font-black text-zinc-900 text-base leading-snug">
                          {meta.cleanDescription}
                        </p>
                      </div>

                      <div className="p-3.5 rounded-2xl bg-zinc-50 border border-zinc-200/80 space-y-2">
                        <div className="flex justify-between gap-2">
                          <span className="text-zinc-500">
                            Data e hora exata:
                          </span>
                          <strong className="text-zinc-900 text-right">
                            {formatSafeDateTime(
                              selectedTx.created_at,
                              "dd/MM/yyyy 'às' HH:mm:ss",
                            )}
                          </strong>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-zinc-500">Categoria:</span>
                          <Badge className="bg-white text-zinc-700 border border-zinc-200 shadow-none text-[10px]">
                            {meta.tierLabel}
                          </Badge>
                        </div>
                        {meta.paymentMethod && (
                          <div className="flex justify-between gap-2">
                            <span className="text-zinc-500">
                              Forma de pagamento:
                            </span>
                            <strong className="text-zinc-900">
                              {meta.paymentMethod}
                            </strong>
                          </div>
                        )}
                        {meta.paidBrl !== null && (
                          <div className="flex justify-between gap-2">
                            <span className="text-zinc-500">Valor pago:</span>
                            <strong className="text-emerald-700">
                              R${" "}
                              {meta.paidBrl.toLocaleString("pt-BR", {
                                minimumFractionDigits: 2,
                              })}
                              {meta.hourlyRateBrl
                                ? ` (R$ ${meta.hourlyRateBrl.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}/h)`
                                : ""}
                            </strong>
                          </div>
                        )}
                        {meta.asaasPaymentId && (
                          <div className="flex justify-between gap-2">
                            <span className="text-zinc-500">
                              Ref. Pagamento:
                            </span>
                            <span className="font-mono font-bold text-zinc-700">
                              {meta.asaasPaymentId}
                            </span>
                          </div>
                        )}
                      </div>

                      {linkedBooking && (
                        <div className="p-3.5 rounded-2xl bg-blue-50/70 border border-blue-200/80 space-y-1.5">
                          <p className="text-[10px] font-black uppercase tracking-wider text-blue-800 flex items-center gap-1.5">
                            <Building2 className="w-3.5 h-3.5" />
                            Reserva Vinculada
                          </p>
                          <div className="flex justify-between gap-2">
                            <span className="text-blue-900/70">Sala:</span>
                            <strong className="text-blue-950">
                              {linkedBooking.room_name}
                            </strong>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-blue-900/70">
                              Horário reservado:
                            </span>
                            <strong className="text-blue-950">
                              {formatSafeDateTime(
                                linkedBooking.start_time,
                                "dd/MM/yyyy",
                              )}{" "}
                              •{" "}
                              {formatSafeDateTime(
                                linkedBooking.start_time,
                                "HH:mm",
                              )}{" "}
                              às{" "}
                              {formatSafeDateTime(
                                linkedBooking.end_time,
                                "HH:mm",
                              )}
                            </strong>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-blue-900/70">
                              Reservada em:
                            </span>
                            <span className="font-semibold text-blue-950">
                              {formatSafeDateTime(
                                linkedBooking.created_at,
                                "dd/MM/yyyy 'às' HH:mm",
                              )}
                            </span>
                          </div>
                          {linkedBooking.cancelled_at && (
                            <>
                              <div className="pt-1.5 mt-1.5 border-t border-blue-200/80 flex justify-between gap-2">
                                <span className="text-blue-900/70">
                                  Cancelada em:
                                </span>
                                <strong className="text-blue-950">
                                  {formatSafeDateTime(
                                    linkedBooking.cancelled_at,
                                    "dd/MM/yyyy 'às' HH:mm",
                                  )}
                                </strong>
                              </div>
                              <div className="flex justify-between gap-2">
                                <span className="text-blue-900/70">
                                  Cancelada por:
                                </span>
                                <strong className="text-blue-950">
                                  {formatCancellationActorForUser(
                                    linkedBooking.cancelled_by_role,
                                  )}{" "}
                                  (
                                  {formatCancellationOrigin(
                                    linkedBooking.cancellation_origin,
                                  )}
                                  )
                                </strong>
                              </div>
                            </>
                          )}
                        </div>
                      )}

                      {meta.isCreditTx && selectedTx.expires_at && (
                        <div
                          className={`p-3.5 rounded-2xl border flex items-center justify-between ${
                            isExpiredBatch
                              ? "bg-red-50 border-red-200 text-red-800"
                              : "bg-amber-50/70 border-amber-200 text-amber-900"
                          }`}
                        >
                          <span className="font-bold flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5" />
                            {isExpiredBatch
                              ? "Lote expirado em"
                              : "Validade dos créditos"}
                          </span>
                          <strong className="text-sm font-black">
                            {formatSafeDateTime(
                              selectedTx.expires_at,
                              "dd/MM/yyyy",
                            )}
                          </strong>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
          </DialogContent>
        </Dialog>

        <Dialog open={isHowItWorksOpen} onOpenChange={setIsHowItWorksOpen}>
          <DialogContent className="sm:max-w-md rounded-[2rem] p-6 bg-white border-0 [&>button]:hidden">
            <button
              onClick={() => setIsHowItWorksOpen(false)}
              className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-500 transition-colors z-50"
            >
              <X className="w-4 h-4" />
            </button>
            <DialogTitle className="sr-only">Como Funciona</DialogTitle>
            <DialogDescription className="sr-only">
              Regras da carteira e validade de horas
            </DialogDescription>

            <DialogHeader className="mb-4">
              <div className="w-12 h-12 bg-zinc-100 rounded-2xl flex items-center justify-center mb-4">
                <HelpCircle className="w-6 h-6 text-zinc-600" />
              </div>
              <h2 className="text-2xl font-black text-zinc-900">
                Como funciona o Fusion Pass
              </h2>
            </DialogHeader>

            <div className="space-y-6">
              <div className="flex gap-4 items-start">
                <div className="w-10 h-10 rounded-full bg-zinc-50 flex items-center justify-center shrink-0 border border-zinc-100">
                  <Clock className="w-5 h-5 text-zinc-600" />
                </div>
                <div>
                  <h4 className="font-black text-zinc-900">
                    Validade de 30 dias
                  </h4>
                  <p className="text-sm text-zinc-500 font-medium leading-relaxed mt-1">
                    Todos os pacotes de horas que você adquire possuem uma
                    validade de exatos 30 dias a partir do momento do pagamento.
                  </p>
                </div>
              </div>
              <div className="flex gap-4 items-start">
                <div className="w-10 h-10 rounded-full bg-zinc-50 flex items-center justify-center shrink-0 border border-zinc-100">
                  <ArrowDownRight className="w-5 h-5 text-zinc-600" />
                </div>
                <div>
                  <h4 className="font-black text-zinc-900">
                    Efeito Cascata (Vantagem)
                  </h4>
                  <p className="text-sm text-zinc-500 font-medium leading-relaxed mt-1">
                    Pacotes de alto padrão podem alugar salas de padrão menor.
                    Ex: Se você usar suas horas “Premium” em uma sala “Basic”, o
                    sistema descontará da sua carteira Premium automaticamente.
                  </p>
                </div>
              </div>
              <div className="flex gap-4 items-start">
                <div className="w-10 h-10 rounded-full bg-zinc-50 flex items-center justify-center shrink-0 border border-zinc-100">
                  <Gift className="w-5 h-5 text-zinc-600" />
                </div>
                <div>
                  <h4 className="font-black text-zinc-900">Fusion Gift</h4>
                  <p className="text-sm text-zinc-500 font-medium leading-relaxed mt-1">
                    O mês está acabando e sobraram horas? Não as perca!
                    Transfira gratuitamente para um colega médico e ajude-o no
                    início da carreira.
                  </p>
                </div>
              </div>
            </div>

            <DialogFooter className="mt-6 border-t border-zinc-100 pt-4">
              <Button
                onClick={() => setIsHowItWorksOpen(false)}
                className="w-full h-12 bg-zinc-900 hover:bg-zinc-800 text-white font-black rounded-xl"
              >
                Entendi
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  if (view === "overview") {
    const tierInfo = getTierInfo(bookingsCount, !!isProfileComplete);

    let subUsagePercent = 0;
    let subSavedAmount = 0;
    let subNextRenewal = "";
    let subPrice = 0;
    let hoursLeft = 0;
    let totalPlanHours = 0;
    let TierIcon = Shield;
    let tierColor = "text-zinc-600";
    let tierBg = "bg-zinc-50 border-zinc-200";

    if (activeSub) {
      hoursLeft =
        walletBalances[activeSub.tier as keyof typeof walletBalances] || 0;
      totalPlanHours = activeSub.hours || 10;
      subUsagePercent = Math.max(
        0,
        Math.min(100, ((totalPlanHours - hoursLeft) / totalPlanHours) * 100),
      );

      const baseHourlyRate = 45;
      const discountPerHour =
        activeSub.tier === "master" ? 15 : activeSub.tier === "vip" ? 10 : 5;
      subSavedAmount = totalPlanHours * discountPerHour;
      subPrice = totalPlanHours * (baseHourlyRate - discountPerHour);

      const renewalRaw =
        activeSub.next_due_date || activeSub.current_period_end || null;
      subNextRenewal = renewalRaw
        ? formatSafeDateTime(renewalRaw, "dd/MM/yyyy")
        : format(addDays(new Date(), 30), "dd/MM/yyyy");

      TierIcon =
        activeSub.tier === "master"
          ? Crown
          : activeSub.tier === "vip"
            ? Star
            : Shield;
      tierColor =
        activeSub.tier === "master"
          ? "text-amber-500"
          : activeSub.tier === "vip"
            ? "text-[#BF4B24]"
            : "text-zinc-700";
      tierBg =
        activeSub.tier === "master"
          ? "bg-amber-50 border-amber-100"
          : activeSub.tier === "vip"
            ? "bg-orange-50 border-orange-100"
            : "bg-zinc-100 border-zinc-200";
    }

    return (
      <div className="space-y-6 max-w-md mx-auto w-full animate-in fade-in pb-24 pt-8 px-4">
        <div className="text-center mb-6">
          <h2 className="text-2xl font-black text-zinc-900 tracking-tight">
            Meu Perfil
          </h2>
        </div>

        <div className="bg-white rounded-[2rem] p-6 shadow-sm border border-zinc-200 flex flex-col gap-6">
          <div className="flex gap-4 items-center">
            <div className="w-16 h-16 rounded-full bg-zinc-100 flex items-center justify-center overflow-hidden shrink-0 border-2 border-zinc-50 shadow-inner">
              {formData.avatar_url ? (
                <img
                  src={formData.avatar_url}
                  alt="Avatar"
                  className="w-full h-full object-cover"
                />
              ) : (
                <User className="w-8 h-8 text-zinc-400" />
              )}
            </div>
            <div className="flex-1 overflow-hidden">
              <h2 className="text-lg font-black text-zinc-900 leading-tight truncate">
                {formData.full_name || "Completar Cadastro"}
              </h2>
              <p className="text-sm text-zinc-500 font-medium truncate mb-2">
                {formData.email}
              </p>
              <Badge
                className={`border-0 font-bold px-2 py-0.5 shadow-none ${tierInfo.bg} ${tierInfo.color}`}
              >
                <tierInfo.icon className="w-3.5 h-3.5 mr-1" /> Nível{" "}
                {tierInfo.name}
              </Badge>
            </div>
          </div>

          <div className="pt-4 border-t border-zinc-100">
            <div className="flex justify-between items-end mb-2">
              <p className="text-[11px] font-bold text-zinc-500 uppercase tracking-wider">
                {tierInfo.message}
              </p>
              <span className="text-xs font-black text-zinc-900">
                {!tierInfo.isMax && `${tierInfo.current} / ${tierInfo.next}`}
              </span>
            </div>
            <div className="h-2 w-full bg-zinc-100 rounded-full overflow-hidden mb-3">
              <div
                className={`h-full rounded-full transition-all duration-1000 ${tierInfo.bar}`}
                style={{ width: `${tierInfo.percent}%` }}
              />
            </div>
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-xl border ${tierInfo.bg.replace("bg-", "border-").replace("100", "200")} ${tierInfo.bg.replace("100", "50")}`}
            >
              <Trophy className={`w-4 h-4 shrink-0 ${tierInfo.color}`} />
              <p className={`text-xs font-bold ${tierInfo.color}`}>
                <span className="opacity-70 uppercase tracking-wider text-[9px] block mb-0.5">
                  Sua Recompensa
                </span>
                {tierInfo.reward}
              </p>
            </div>
          </div>
        </div>

        <div
          onClick={() => setView("wallet")}
          className="cursor-pointer bg-[#BF4B24] rounded-[2rem] p-6 text-white shadow-lg shadow-orange-500/20 flex items-center justify-between hover:scale-[1.02] transition-transform duration-300"
        >
          <div>
            <p className="text-xs font-bold text-white/90 uppercase tracking-widest mb-1 flex items-center gap-2">
              <Wallet className="w-4 h-4" /> Créditos Totais & Extrato
            </p>
            <div className="flex items-baseline gap-1.5 tabular-nums">
              <span className="text-5xl font-black">{totalBalance}</span>
              <span className="text-xl font-bold text-white/90">CR</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-full bg-white/20 flex items-center justify-center backdrop-blur-md">
            <ChevronRight className="w-6 h-6 text-white" />
          </div>
        </div>

        {activeSub && (
          <div className="bg-white rounded-[2rem] p-6 shadow-sm border border-zinc-200 flex flex-col relative overflow-hidden">
            <div
              className={`absolute -right-10 -top-10 w-40 h-40 rounded-full blur-3xl pointer-events-none opacity-20 ${activeSub.tier === "master" ? "bg-amber-500" : activeSub.tier === "vip" ? "bg-[#BF4B24]" : "bg-zinc-400"}`}
            />

            <div className="relative z-10 flex flex-col gap-6">
              <div className="flex justify-between items-start">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-12 h-12 rounded-2xl flex items-center justify-center border shadow-sm ${tierBg}`}
                  >
                    <TierIcon className={`w-6 h-6 ${tierColor}`} />
                  </div>
                  <div>
                    <p className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-0.5">
                      Assinatura Ativa
                    </p>
                    <h3 className="text-xl font-black text-zinc-900 leading-tight">
                      Fusion Pass+ {formatTierDisplay(activeSub.tier)}
                    </h3>
                  </div>
                </div>
                <Badge className="bg-emerald-100 text-emerald-700 border-0 font-bold uppercase tracking-wider text-[10px] px-2 py-1 shadow-none">
                  Ativo
                </Badge>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-3 tabular-nums">
                <div className="bg-zinc-50 rounded-xl p-3 border border-zinc-100">
                  <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1 flex items-center gap-1.5">
                    <CalendarDays className="w-3 h-3" /> Renovação
                  </p>
                  <p className="font-black text-zinc-900 text-sm">
                    {subNextRenewal}
                  </p>
                </div>
                <div className="bg-zinc-50 rounded-xl p-3 border border-zinc-100">
                  <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1 flex items-center gap-1.5">
                    <TrendingUp className="w-3 h-3" /> Economizado
                  </p>
                  <p className="font-black text-emerald-600 text-sm">
                    R$ {subSavedAmount},00
                  </p>
                </div>
                <div className="bg-zinc-50 rounded-xl p-3 border border-zinc-100 col-span-2 md:col-span-1">
                  <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1 flex items-center gap-1.5">
                    <Wallet className="w-3 h-3" /> Fatura Mensal
                  </p>
                  <p className="font-black text-zinc-900 text-sm">
                    R$ {activeSub.price || subPrice},00{" "}
                    <span className="text-[10px] text-zinc-400 font-medium">
                      /mês
                    </span>
                  </p>
                </div>
              </div>

              <div className="bg-zinc-50 border border-zinc-100 rounded-xl p-4 tabular-nums">
                <div className="flex justify-between items-end mb-2">
                  <p className="text-xs font-bold text-zinc-600">
                    Uso do Pacote Atual
                  </p>
                  <p className="text-xs font-black text-zinc-900">
                    {Math.max(0, totalPlanHours - hoursLeft)}{" "}
                    <span className="text-zinc-400 font-medium">
                      de {totalPlanHours}h
                    </span>
                  </p>
                </div>
                <div className="h-2.5 w-full bg-zinc-200 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-1000 ${activeSub.tier === "master" ? "bg-amber-500" : activeSub.tier === "vip" ? "bg-[#BF4B24]" : "bg-zinc-800"}`}
                    style={{ width: `${subUsagePercent}%` }}
                  />
                </div>
                {hoursLeft > 0 ? (
                  <p className="text-[10px] font-bold text-emerald-600 mt-2 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" /> Você ainda tem{" "}
                    {hoursLeft}h disponíveis neste ciclo.
                  </p>
                ) : (
                  <p className="text-[10px] font-bold text-amber-600 mt-2 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Horas esgotadas.
                    Descontos avulsos liberados.
                  </p>
                )}
              </div>

              <div className="pt-2 flex justify-between items-center gap-4">
                <Button
                  onClick={handleCancelSubscription}
                  disabled={cancelingSub}
                  variant="ghost"
                  className="text-red-500 hover:text-red-600 hover:bg-red-50 text-xs font-bold px-0 md:px-4"
                >
                  {cancelingSub ? "Processando..." : "Cancelar Assinatura"}
                </Button>
                <Button
                  onClick={() => {
                    setView("wallet");
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="bg-zinc-900 hover:bg-zinc-800 text-white font-bold text-xs rounded-xl shadow-md"
                >
                  <History className="w-4 h-4 mr-2" />
                  Ver Extrato
                </Button>
              </div>
            </div>
          </div>
        )}

        {!isProfileComplete && (
          <div className="bg-red-50 border border-red-200 p-4 rounded-[2rem] flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-red-900">Ação Necessária</p>
              <p className="text-xs text-red-700 font-medium mt-1 mb-2">
                Preencha seu CPF, Endereço e Data de Nascimento para reservar
                salas.
              </p>
              <Button
                onClick={() => setView("edit")}
                size="sm"
                className="bg-red-600 hover:bg-red-700 text-white font-bold h-8 rounded-xl shadow-sm"
              >
                Completar Agora
              </Button>
            </div>
          </div>
        )}

        <div className="bg-white rounded-[2rem] shadow-sm border border-zinc-200 overflow-hidden divide-y divide-zinc-100">
          <button
            onClick={() => setView("edit")}
            className="w-full flex items-center justify-between p-5 hover:bg-zinc-50 transition-colors"
          >
            <div className="flex items-center gap-4">
              <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center text-zinc-600 border border-zinc-200">
                <FileText className="w-5 h-5" />
              </div>
              <div className="text-left">
                <p className="font-bold text-zinc-900">Meus Dados</p>
                <p className="text-xs font-medium text-zinc-500 mt-0.5">
                  Informações pessoais e endereço
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 text-zinc-300" />
          </button>

          <button
            onClick={() =>
              toast({
                title: "Central de Ajuda",
                description: "Redirecionando para o suporte...",
              })
            }
            className="w-full flex items-center justify-between p-5 hover:bg-zinc-50 transition-colors"
          >
            <div className="flex items-center gap-4">
              <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center text-zinc-600 border border-zinc-200">
                <HelpCircle className="w-5 h-5" />
              </div>
              <div className="text-left">
                <p className="font-bold text-zinc-900">Central de Ajuda</p>
                <p className="text-xs font-medium text-zinc-500 mt-0.5">
                  Dúvidas frequentes e suporte
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 text-zinc-300" />
          </button>

          <button
            onClick={handleLogout}
            className="w-full flex items-center justify-between p-5 hover:bg-red-50/50 transition-colors group"
          >
            <div className="flex items-center gap-4">
              <div className="w-10 h-10 rounded-full bg-red-50 flex items-center justify-center text-red-500 border border-red-100 group-hover:bg-red-100 transition-colors">
                <LogOut className="w-5 h-5" />
              </div>
              <div className="text-left">
                <p className="font-bold text-red-600">Encerrar Sessão</p>
                <p className="text-xs font-medium text-red-500/70 mt-0.5">
                  Sair da sua conta
                </p>
              </div>
            </div>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 lg:p-8 animate-in slide-in-from-right-8 duration-300 max-w-4xl mx-auto w-full pb-32">
      <div className="mb-6 flex items-center gap-4">
        <button
          onClick={() => setView("overview")}
          className="w-10 h-10 bg-white border border-zinc-200 rounded-full flex items-center justify-center hover:bg-zinc-50 text-zinc-600"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-2xl font-black text-zinc-900">
            Completar Perfil
          </h1>
          <p className="text-sm text-zinc-500 font-medium">
            Preencha seus dados para habilitar reservas.
          </p>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        <div className="bg-white border border-zinc-200 p-6 rounded-[2rem] shadow-sm flex flex-col sm:flex-row items-center gap-6">
          <div className="relative group shrink-0">
            <div className="w-24 h-24 rounded-full overflow-hidden bg-zinc-100 border-2 border-zinc-200">
              {formData.avatar_url ? (
                <img
                  src={formData.avatar_url}
                  alt="Avatar"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-zinc-400">
                  <User className="w-10 h-10" />
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="absolute bottom-0 right-0 w-8 h-8 bg-zinc-900 rounded-full flex items-center justify-center text-white border-2 border-white hover:bg-zinc-800 transition-colors shadow-sm"
            >
              {uploadingImage ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Camera className="w-4 h-4" />
              )}
            </button>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleImageUpload}
              accept="image/*"
              className="hidden"
            />
          </div>
          <div className="text-center sm:text-left">
            <h3 className="font-bold text-zinc-900 flex items-center justify-center sm:justify-start gap-2">
              Foto de Perfil{" "}
              <span className="text-xs text-zinc-400 font-normal">
                (Opcional)
              </span>
            </h3>
            <p className="text-xs text-zinc-500 mt-1">
              Sua foto será mostrada para os anfitriões ao realizar uma reserva.
            </p>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 p-6 md:p-8 rounded-[2rem] shadow-sm">
          <h3 className="text-lg font-black text-zinc-900 mb-6 flex items-center gap-2">
            <User className="w-5 h-5 text-[#BF4B24]" /> Dados Pessoais
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <Label className="font-bold text-zinc-700">
                Nome Completo <RequiredAsterisk />
              </Label>
              <Input
                required
                value={formData.full_name}
                onChange={(e) =>
                  setFormData({ ...formData, full_name: e.target.value })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-bold text-zinc-700">
                CPF <RequiredAsterisk />
              </Label>
              <Input
                required
                placeholder="000.000.000-00"
                value={formData.cpf}
                onChange={handleCpfChange}
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-bold text-zinc-700">
                Data de Nascimento <RequiredAsterisk />
              </Label>
              <Input
                type="text"
                required
                placeholder="DD/MM/AAAA"
                value={formData.birth_date}
                onChange={handleDateChange}
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-bold text-zinc-700">
                Telefone / WhatsApp <RequiredAsterisk />
              </Label>
              <Input
                required
                placeholder="(00) 00000-0000"
                value={formData.phone}
                onChange={(e) =>
                  setFormData({ ...formData, phone: e.target.value })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>

            <div className="space-y-2 md:col-span-2 pt-4 border-t border-zinc-100">
              <h4 className="font-bold text-zinc-700 mb-2">
                Registro Profissional
              </h4>
            </div>

            <div className="space-y-2">
              <Label className="font-bold text-zinc-700">
                Conselho e Número <RequiredAsterisk />
              </Label>
              <div className="flex gap-2">
                <select
                  required
                  value={formData.council}
                  onChange={(e) =>
                    setFormData({ ...formData, council: e.target.value })
                  }
                  className="h-12 bg-zinc-50 border border-zinc-200 rounded-xl px-3 outline-none w-28 font-bold text-zinc-700 focus:border-[#BF4B24] focus:ring-2 focus:ring-[#BF4B24]/20"
                >
                  <option value="CRM">CRM</option>
                  <option value="CRP">CRP</option>
                  <option value="CRO">CRO</option>
                  <option value="CREFITO">CREFITO</option>
                  <option value="OUTRO">Outro</option>
                </select>
                <Input
                  required
                  placeholder="Nº do Registro"
                  value={formData.council_number}
                  onChange={(e) =>
                    setFormData({ ...formData, council_number: e.target.value })
                  }
                  className="h-12 bg-zinc-50 border-zinc-200 rounded-xl flex-1 focus-visible:ring-[#BF4B24]/20"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label className="font-bold text-zinc-700">
                Especialidade <RequiredAsterisk />
              </Label>
              <Input
                required
                placeholder="Ex: Psicologia Clínica"
                value={formData.specialty}
                onChange={(e) =>
                  setFormData({ ...formData, specialty: e.target.value })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 p-6 md:p-8 rounded-[2rem] shadow-sm">
          <h3 className="text-lg font-black text-zinc-900 mb-6 flex items-center gap-2">
            <MapPin className="w-5 h-5 text-[#BF4B24]" /> Endereço Residencial
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
            <div className="space-y-2 md:col-span-4">
              <Label className="font-bold text-zinc-700">
                CEP <RequiredAsterisk />
              </Label>
              <div className="relative flex items-center">
                <Input
                  required
                  placeholder="00000-000"
                  value={formData.cep}
                  onChange={handleCepChange}
                  className="h-12 bg-zinc-50 border-zinc-200 rounded-xl pr-12 focus-visible:ring-[#BF4B24]/20"
                />
                <Button
                  type="button"
                  onClick={handleSearchCep}
                  disabled={cepLoading || formData.cep.length < 8}
                  className="absolute right-1 top-1 bottom-1 w-10 h-10 rounded-lg p-0 bg-zinc-900 text-white hover:bg-zinc-800"
                >
                  {cepLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Search className="w-4 h-4" />
                  )}
                </Button>
              </div>
            </div>

            <div className="space-y-2 md:col-span-8">
              <Label className="font-bold text-zinc-700">
                Rua / Logradouro <RequiredAsterisk />
              </Label>
              <Input
                required
                placeholder="Ex: Av. Salgado Filho"
                value={formData.address_street}
                onChange={(e) =>
                  setFormData({ ...formData, address_street: e.target.value })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>

            <div className="space-y-2 md:col-span-4">
              <Label className="font-bold text-zinc-700">
                Número <RequiredAsterisk />
              </Label>
              <Input
                required
                placeholder="Ex: 1234"
                value={formData.address_number}
                onChange={(e) =>
                  setFormData({ ...formData, address_number: e.target.value })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>

            <div className="space-y-2 md:col-span-8">
              <Label className="font-bold text-zinc-700">
                Complemento{" "}
                <span className="text-xs text-zinc-400 font-normal">
                  (Opcional)
                </span>
              </Label>
              <Input
                placeholder="Apto, Bloco, etc."
                value={formData.address_complement}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    address_complement: e.target.value,
                  })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>

            <div className="space-y-2 md:col-span-4">
              <Label className="font-bold text-zinc-700">
                Bairro <RequiredAsterisk />
              </Label>
              <Input
                required
                value={formData.address_neighborhood}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    address_neighborhood: e.target.value,
                  })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>

            <div className="space-y-2 md:col-span-5">
              <Label className="font-bold text-zinc-700">
                Cidade <RequiredAsterisk />
              </Label>
              <Input
                required
                value={formData.address_city}
                onChange={(e) =>
                  setFormData({ ...formData, address_city: e.target.value })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>

            <div className="space-y-2 md:col-span-3">
              <Label className="font-bold text-zinc-700">
                Estado (UF) <RequiredAsterisk />
              </Label>
              <Input
                required
                maxLength={2}
                placeholder="RN"
                value={formData.address_state}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    address_state: e.target.value.toUpperCase(),
                  })
                }
                className="h-12 bg-zinc-50 border-zinc-200 rounded-xl focus-visible:ring-[#BF4B24]/20"
              />
            </div>
          </div>
        </div>

        <div className="pt-4 flex justify-end">
          <Button
            type="submit"
            disabled={saving}
            className="w-full md:w-auto h-14 px-10 rounded-xl bg-[#BF4B24] hover:bg-[#9A3C1D] text-white font-black shadow-lg shadow-orange-500/20 text-lg"
          >
            {saving ? (
              <Loader2 className="w-5 h-5 mr-2 animate-spin" />
            ) : (
              <Save className="w-5 h-5 mr-2" />
            )}
            {saving ? "Salvando..." : "Salvar Perfil"}
          </Button>
        </div>
      </form>
    </div>
  );
}
