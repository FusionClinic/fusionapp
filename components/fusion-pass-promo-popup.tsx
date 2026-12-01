"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import {
  CampaignRulesModal,
  extractCampaignRulesText,
} from "@/components/campaign-rules-modal";
import {
  X,
  ChevronRight,
  ChevronDown,
  ArrowLeft,
  Loader2,
  QrCode,
  CreditCard,
  Copy,
  ShieldCheck,
  CheckCircle2,
  CalendarClock,
  ArrowLeftRight,
  Unlock,
  HelpCircle,
  Flame,
  Clock,
  Building2,
  FileText,
  RefreshCw,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";

export interface FusionPassPromoPopupProps {
  onSelectPlan?: (pkg?: any) => void;
  imageSrc?: string;
  suspendAutoOpen?: boolean;
  isSubscriber?: boolean;
  currentTier?: string | null;
}

type TierKey = "start" | "vip" | "master";

const REFERENCE_AVULSO_RATES: Record<TierKey, number> = {
  start: 45,
  vip: 55,
  master: 80,
};

const VISITOR_SEEN_KEY = "fusion_promo_seen_visitor_v6";
const AUTH_SEEN_PREFIX = "fusion_promo_seen_auth_v6_";

function normalizeTier(raw?: string | null): TierKey {
  const t = String(raw || "start")
    .toLowerCase()
    .trim();
  if (t.includes("master") || t.includes("premium")) return "master";
  if (t.includes("vip")) return "vip";
  return "start";
}

function formatTierName(tier: TierKey): string {
  if (tier === "master") return "Premium";
  if (tier === "vip") return "VIP";
  return "Basic";
}

const formatBRL = (val: number) =>
  val.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function isReviewModalCurrentlyActive(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.documentElement.getAttribute("data-fusion-review-open") ===
      "true" ||
    Boolean(document.querySelector('[data-fusion-review-modal="true"]'))
  );
}

export function FusionPassPromoPopup({
  onSelectPlan,
  imageSrc = "/fusion-pass-popup.png",
  suspendAutoOpen = false,
}: FusionPassPromoPopupProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [supabase] = useState(() => createClient());

  const [isOpen, setIsOpen] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [step, setStep] = useState<"banner" | "plans" | "checkout">("banner");
  const [showRulesDetails, setShowRulesDetails] = useState(false);
  const [isCampaignRulesOpen, setIsCampaignRulesOpen] = useState(false);

  const [activeCampaign, setActiveCampaign] = useState<{
    id: string;
    name: string;
    discountValue: number;
    discountType: string;
    rulesText: string | null;
  } | null>(null);
  const [blackImgError, setBlackImgError] = useState(false);

  const [packages, setPackages] = useState<any[]>([]);
  const [loadingPkgs, setLoadingPkgs] = useState(false);
  const [selectedTier, setSelectedTier] = useState<TierKey>("vip");
  const [selectedPkg, setSelectedPkg] = useState<any | null>(null);

  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<any | null>(null);

  const [billingType, setBillingType] = useState<"PIX" | "CREDIT_CARD">("PIX");
  const [processingPayment, setProcessingPayment] = useState(false);
  const [checkingPix, setCheckingPix] = useState(false);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [pixQrCode, setPixQrCode] = useState<string | null>(null);
  const [pixCopyPaste, setPixCopyPaste] = useState<string | null>(null);

  const [customerCpf, setCustomerCpf] = useState("");
  const [customerCep, setCustomerCep] = useState("");
  const [useSavedCard, setUseSavedCard] = useState(false);
  const [holderName, setHolderName] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [expiryMonth, setExpiryMonth] = useState("");
  const [expiryYear, setExpiryYear] = useState("");
  const [ccv, setCcv] = useState("");

  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const suspendRef = useRef<boolean>(suspendAutoOpen);
  const pixConfirmedRef = useRef<boolean>(false);

  useEffect(() => {
    suspendRef.current = suspendAutoOpen;
    if (suspendAutoOpen && timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (suspendAutoOpen && isOpen && step === "banner") {
      setIsOpen(false);
    }
  }, [suspendAutoOpen, isOpen, step]);

  const getActiveStorageKey = useCallback(
    (uid?: string | null, campId?: string | null) => {
      const suffix = campId ? `_camp_${campId}` : "";
      return uid
        ? `${AUTH_SEEN_PREFIX}${uid}${suffix}`
        : `${VISITOR_SEEN_KEY}${suffix}`;
    },
    [],
  );

  const openModal = useCallback(
    (initialStep: "banner" | "plans" = "banner", forceManual = false) => {
      if (
        !forceManual &&
        (suspendRef.current || isReviewModalCurrentlyActive())
      ) {
        return;
      }

      setStep(initialStep);
      setPaymentId(null);
      setPixQrCode(null);
      setPixCopyPaste(null);
      pixConfirmedRef.current = false;
      setShowRulesDetails(false);
      setIsClosing(false);
      setIsOpen(true);

      if (typeof document !== "undefined") {
        document.documentElement.setAttribute(
          "data-fusion-promo-active",
          "true",
        );
      }
    },
    [],
  );

  const handleClose = useCallback(() => {
    try {
      const storageKey = getActiveStorageKey(
        currentUserId,
        activeCampaign?.id || null,
      );
      sessionStorage.setItem(storageKey, "true");
    } catch {}

    setIsCampaignRulesOpen(false);
    setIsClosing(true);
    setTimeout(() => {
      setIsOpen(false);
      setIsClosing(false);
      setStep("banner");
      setPaymentId(null);
      setShowRulesDetails(false);

      setTimeout(() => {
        if (typeof document !== "undefined") {
          document.documentElement.removeAttribute("data-fusion-promo-active");
        }
      }, 8000);
    }, 200);
  }, [currentUserId, activeCampaign?.id, getActiveStorageKey]);

  const handleExploreCampaignRooms = useCallback(() => {
    try {
      const storageKey = getActiveStorageKey(
        currentUserId,
        activeCampaign?.id || null,
      );
      sessionStorage.setItem(storageKey, "true");
    } catch {}

    setIsCampaignRulesOpen(false);
    setIsClosing(true);
    setTimeout(() => {
      setIsOpen(false);
      setIsClosing(false);
      if (typeof document !== "undefined") {
        document.documentElement.removeAttribute("data-fusion-promo-active");
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("open-campaign-rooms-search"));
      }
    }, 180);
  }, [currentUserId, activeCampaign?.id, getActiveStorageKey]);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      window.location.pathname.startsWith("/admin")
    ) {
      return;
    }

    let isMounted = true;

    async function initPopupData() {
      setLoadingPkgs(true);
      try {
        const [
          { data: sessionData },
          { data: pkgsData },
          { data: couponsData },
        ] = await Promise.all([
          supabase.auth.getSession(),
          supabase
            .from("packages")
            .select("id, tier, hours, price, active")
            .eq("active", true)
            .order("hours", { ascending: true }),
          supabase
            .from("coupons")
            .select("*")
            .eq("is_active", true)
            .order("created_at", { ascending: false }),
        ]);

        if (!isMounted) return;

        if (couponsData && couponsData.length > 0) {
          const now = new Date();
          const todayIso = now.toISOString().slice(0, 10);

          const validCamp = couponsData.find((c: any) => {
            if (c.valid_until && new Date(c.valid_until) < now) return false;
            if (
              c.max_uses &&
              Number(c.current_uses || 0) >= Number(c.max_uses)
            ) {
              return false;
            }

            let rules = c.schedule_rules;
            if (typeof rules === "string") {
              try {
                rules = JSON.parse(rules);
              } catch {
                rules = null;
              }
            }

            if (
              rules?.start_date &&
              todayIso < String(rules.start_date).slice(0, 10)
            ) {
              return false;
            }

            const showOnCal =
              typeof c.show_on_calendar === "boolean"
                ? c.show_on_calendar
                : Boolean(rules?.show_on_calendar);

            const isCampaign =
              Boolean(rules?.is_campaign) ||
              Boolean(rules?.enabled) ||
              showOnCal;

            return isCampaign && showOnCal;
          });

          if (validCamp) {
            let parsedRules = validCamp.schedule_rules;
            if (typeof parsedRules === "string") {
              try {
                parsedRules = JSON.parse(parsedRules);
              } catch {
                parsedRules = null;
              }
            }
            setActiveCampaign({
              id: validCamp.id,
              name:
                validCamp.campaign_name ||
                parsedRules?.campaign_name ||
                "BLACK FUSION",
              discountValue: Number(validCamp.discount_value || 50),
              discountType: validCamp.type || "percentage",
              rulesText: extractCampaignRulesText(validCamp),
            });
          } else {
            setActiveCampaign(null);
          }
        } else {
          setActiveCampaign(null);
        }

        const sessionUser = sessionData?.session?.user || null;
        const uid = sessionUser?.id || null;

        setIsAuthenticated(Boolean(sessionUser));
        setCurrentUserId(uid);

        if (sessionUser) {
          const { data: prof } = await supabase
            .from("profiles")
            .select(
              "id, full_name, email, cpf, cep, cc_token, cc_last4, cc_brand",
            )
            .eq("id", sessionUser.id)
            .maybeSingle();

          if (prof && isMounted) {
            setUserProfile(prof);
            setCustomerCpf(prof.cpf || "");
            setCustomerCep(prof.cep || "");
            setHolderName(prof.full_name || "");
            setUseSavedCard(Boolean(prof.cc_token));
          }
        }

        if (pkgsData && pkgsData.length > 0) {
          setPackages(pkgsData);
        } else {
          setPackages([
            { id: "b8", tier: "start", hours: 8, price: 280 },
            { id: "b16", tier: "start", hours: 16, price: 534.08 },
            { id: "v8", tier: "vip", hours: 8, price: 340 },
            { id: "v16", tier: "vip", hours: 16, price: 658.08 },
            { id: "m8", tier: "master", hours: 8, price: 500 },
            { id: "m16", tier: "master", hours: 16, price: 848.96 },
          ]);
        }

        const savedIntentRaw = sessionStorage.getItem(
          "fusion_selected_package_intent",
        );
        if (savedIntentRaw && sessionUser) {
          try {
            const parsedPkg = JSON.parse(savedIntentRaw);
            sessionStorage.removeItem("fusion_selected_package_intent");
            setSelectedPkg(parsedPkg);
            setSelectedTier(normalizeTier(parsedPkg.tier));
            setStep("checkout");
            setIsOpen(true);
            return;
          } catch {}
        }
      } catch {
      } finally {
        if (isMounted) setLoadingPkgs(false);
      }
    }

    initPopupData();

    const { data: authListener } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (event === "SIGNED_OUT") {
          setIsAuthenticated(false);
          setCurrentUserId(null);
        } else if (event === "SIGNED_IN" && session?.user) {
          setIsAuthenticated(true);
          setCurrentUserId(session.user.id);
        }
      },
    );

    const handleCustomOpen = (e: Event) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      const customEv = e as CustomEvent;
      const targetStep = customEv.detail?.step === "plans" ? "plans" : "banner";
      if (customEv.detail?.tier) {
        setSelectedTier(normalizeTier(customEv.detail.tier));
      }
      openModal(targetStep, true);
    };

    window.addEventListener("open-fusion-pass", handleCustomOpen);

    return () => {
      isMounted = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      window.removeEventListener("open-fusion-pass", handleCustomOpen);
      authListener.subscription.unsubscribe();
    };
  }, [supabase, openModal]);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      window.location.pathname.startsWith("/admin")
    ) {
      return;
    }

    if (suspendAutoOpen || isReviewModalCurrentlyActive()) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    const storageKey = getActiveStorageKey(
      currentUserId,
      activeCampaign?.id || null,
    );
    const alreadyDismissed = sessionStorage.getItem(storageKey);

    if (alreadyDismissed) return;

    const delayMs = activeCampaign ? 1500 : 3500;

    timerRef.current = setTimeout(() => {
      if (suspendRef.current || isReviewModalCurrentlyActive()) return;
      const checkAgain = sessionStorage.getItem(storageKey);
      if (!checkAgain) {
        openModal("banner", false);
      }
    }, delayMs);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [
    suspendAutoOpen,
    currentUserId,
    activeCampaign,
    getActiveStorageKey,
    openModal,
  ]);

  const checkPixPaymentStatus = useCallback(
    async (manual = false) => {
      if (!paymentId || !selectedPkg || pixConfirmedRef.current) return;

      const hours = Math.max(1, Number(selectedPkg.hours) || 8);
      const rawPrice = Number(selectedPkg.price) || 0;
      const totalPrice =
        hours > 1 && rawPrice <= 120 ? rawPrice * hours : rawPrice;
      const tier = normalizeTier(selectedPkg.tier);
      const pkgName = encodeURIComponent(
        `Fusion Pass+ ${formatTierName(tier)}`,
      );

      if (manual) setCheckingPix(true);
      try {
        const res = await fetch(
          `/api/checkout?checkoutType=package&paymentId=${paymentId}&tier=${tier}&hours=${hours}&price=${totalPrice}&packageName=${pkgName}`,
          { cache: "no-store" },
        );
        if (res.ok) {
          const data = await res.json();
          if (data.confirmed) {
            pixConfirmedRef.current = true;
            toast({
              title: "Fusion Pass+ ativado com sucesso!",
              description: `+${hours}h (${formatTierName(tier)}) já estão disponíveis na sua carteira.`,
            });
            handleClose();
            window.location.reload();
            return;
          }
          if (manual) {
            toast({
              title: "Pagamento ainda em processamento",
              description:
                "Assim que o banco confirmar o PIX, seus créditos serão liberados automaticamente.",
            });
          }
        }
      } catch {
      } finally {
        if (manual) setCheckingPix(false);
      }
    },
    [paymentId, selectedPkg, toast, handleClose],
  );

  useEffect(() => {
    if (!isOpen || step !== "checkout" || !paymentId || !selectedPkg) return;

    const timer = setInterval(() => {
      checkPixPaymentStatus(false);
    }, 4000);

    const handleResume = () => {
      if (document.visibilityState === "visible") {
        checkPixPaymentStatus(false);
      }
    };

    window.addEventListener("focus", handleResume);
    document.addEventListener("visibilitychange", handleResume);

    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", handleResume);
      document.removeEventListener("visibilitychange", handleResume);
    };
  }, [isOpen, step, paymentId, selectedPkg, checkPixPaymentStatus]);

  const handleSelectPackageToBuy = (pkg: any) => {
    if (onSelectPlan) {
      handleClose();
      onSelectPlan(pkg);
      return;
    }

    if (!isAuthenticated) {
      try {
        sessionStorage.setItem(
          "fusion_selected_package_intent",
          JSON.stringify(pkg),
        );
      } catch {}
      handleClose();
      router.push("/login");
      return;
    }

    setSelectedPkg(pkg);
    setPaymentId(null);
    setPixQrCode(null);
    setPixCopyPaste(null);
    pixConfirmedRef.current = false;
    setStep("checkout");
  };

  const handleProcessSubscription = async () => {
    if (!selectedPkg) return;
    setProcessingPayment(true);

    try {
      const hours = Math.max(1, Number(selectedPkg.hours) || 8);
      const rawPrice = Number(selectedPkg.price) || 0;
      const totalPrice =
        hours > 1 && rawPrice <= 120 ? rawPrice * hours : rawPrice;
      const tier = normalizeTier(selectedPkg.tier);

      const payload: Record<string, any> = {
        checkoutType: "package",
        packageId: tier,
        hours,
        packageName: `Fusion Pass+ ${formatTierName(tier)}`,
        price: totalPrice,
        billingType,
        customerCpf,
        customerCep,
      };

      if (billingType === "CREDIT_CARD") {
        if (useSavedCard && userProfile?.cc_token) {
          payload.cardData = {
            useSavedCard: true,
            cpf: customerCpf,
            cep: customerCep,
          };
        } else {
          if (
            !cardNumber ||
            !holderName ||
            !expiryMonth ||
            !expiryYear ||
            !ccv
          ) {
            throw new Error("Preencha todos os dados do cartão.");
          }
          payload.creditCard = {
            holderName,
            number: cardNumber.replace(/\D/g, ""),
            expiryMonth: expiryMonth.replace(/\D/g, ""),
            expiryYear:
              expiryYear.length === 2 ? `20${expiryYear}` : expiryYear,
            ccv: ccv.replace(/\D/g, ""),
          };
          payload.cardData = {
            useSavedCard: false,
            saveCard: true,
            cpf: customerCpf,
            cep: customerCep,
          };
        }
      }

      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data.error || "Não foi possível concluir a assinatura.",
        );
      }

      if (billingType === "PIX") {
        pixConfirmedRef.current = false;
        setPaymentId(data.paymentId);
        setPixQrCode(data.pixQrCode);
        setPixCopyPaste(data.pixCopyPaste);
      } else {
        toast({
          title: "Assinatura ativada com sucesso!",
          description: `+${hours}h foram adicionadas à sua carteira Fusion.`,
        });
        handleClose();
        window.location.reload();
      }
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Atenção",
        description: err.message,
      });
    } finally {
      setProcessingPayment(false);
    }
  };

  if (!isOpen) return null;

  const isBlackCampaignBanner = Boolean(activeCampaign) && step === "banner";
  const bannerPhotoUrl =
    isBlackCampaignBanner && !blackImgError ? "/black.jpeg" : imageSrc;

  const activeCampaignBadge = activeCampaign
    ? activeCampaign.discountType === "percentage"
      ? `-${activeCampaign.discountValue}% OFF`
      : `-R$ ${activeCampaign.discountValue} OFF`
    : null;

  const tierPackages = packages.filter(
    (p) => normalizeTier(p.tier) === selectedTier,
  );

  const checkoutHours = selectedPkg
    ? Math.max(1, Number(selectedPkg.hours) || 8)
    : 8;
  const checkoutRawPrice = selectedPkg ? Number(selectedPkg.price) || 0 : 0;
  const checkoutTotalPrice =
    checkoutHours > 1 && checkoutRawPrice <= 120
      ? checkoutRawPrice * checkoutHours
      : checkoutRawPrice;
  const checkoutHourlyRate = checkoutTotalPrice / checkoutHours;

  return (
    <>
      <style jsx global>{`
        html[data-fusion-promo-active="true"] [class*="pwa"],
        html[data-fusion-promo-active="true"] [id*="pwa"],
        html[data-fusion-promo-active="true"] [data-pwa-prompt] {
          opacity: 0 !important;
          pointer-events: none !important;
          transform: translateY(100%) !important;
        }
      `}</style>

      <CampaignRulesModal
        isOpen={isCampaignRulesOpen}
        onClose={() => setIsCampaignRulesOpen(false)}
        campaignName={activeCampaign?.name}
        rulesText={activeCampaign?.rulesText}
        badgeText={activeCampaignBadge}
      />

      <div
        role="dialog"
        aria-modal="true"
        className={`fixed inset-0 z-[9990] flex items-center justify-center p-4 sm:p-6 transition-opacity duration-200 font-sans ${
          isClosing ? "opacity-0" : "opacity-100"
        }`}
      >
        <div
          aria-hidden="true"
          onClick={(e) => {
            e.stopPropagation();
            handleClose();
          }}
          className="fixed inset-0 bg-black/70 backdrop-blur-[2px] transition-opacity"
        />

        <div
          onClick={(e) => e.stopPropagation()}
          className={`relative z-10 w-full ${
            step === "banner"
              ? "max-w-[355px] sm:max-w-[395px]"
              : "max-w-[390px] sm:max-w-[460px]"
          } ${
            isBlackCampaignBanner
              ? "bg-[#09090B] border border-amber-400/35"
              : "bg-white"
          } rounded-3xl shadow-2xl overflow-hidden transition-all duration-200 ${
            isClosing ? "scale-95 opacity-0" : "scale-100 opacity-100"
          }`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleClose();
            }}
            aria-label="Fechar anúncio"
            title="Fechar"
            className="absolute top-3 right-3 z-50 h-9 px-3 sm:w-9 sm:px-0 rounded-full bg-white hover:bg-stone-100 text-stone-950 font-extrabold text-xs flex items-center justify-center gap-1 shadow-[0_4px_20px_rgba(0,0,0,0.6)] border border-stone-200 transition-transform active:scale-90 cursor-pointer select-none"
          >
            <X className="w-4 h-4 stroke-[2.8] text-stone-950 shrink-0" />
            <span className="sm:hidden">Fechar</span>
          </button>

          {step === "banner" && (
            <div className="flex flex-col">
              <div
                onClick={() => {
                  if (activeCampaign) {
                    handleExploreCampaignRooms();
                  } else {
                    setStep("plans");
                  }
                }}
                className={`relative w-full aspect-square cursor-pointer overflow-hidden group ${
                  isBlackCampaignBanner ? "bg-[#09090B]" : "bg-[#9A3C1D]"
                }`}
              >
                <img
                  src={bannerPhotoUrl}
                  alt={
                    activeCampaign
                      ? `${activeCampaign.name} - Horários em oferta`
                      : "Fusion Pass+ com até 41% de desconto"
                  }
                  onError={() => {
                    if (activeCampaign) setBlackImgError(true);
                  }}
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.02]"
                />
              </div>

              {activeCampaign ? (
                <div className="p-4 sm:p-5 bg-[#09090B] text-white space-y-3 border-t border-white/10">
                  <div className="flex items-center justify-center gap-3 text-[11px] font-semibold text-stone-300">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-[#FBBF24] shrink-0" />
                      Horários avulsos com{" "}
                      {activeCampaign.discountType === "percentage"
                        ? `${activeCampaign.discountValue}% OFF`
                        : `R$ ${activeCampaign.discountValue} OFF`}
                    </span>
                    <span className="text-stone-700">•</span>
                    <span className="flex items-center gap-1">
                      <Building2 className="w-3.5 h-3.5 text-[#FBBF24] shrink-0" />
                      Salas selecionadas
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleExploreCampaignRooms}
                    className="w-full h-11 sm:h-12 rounded-xl bg-[#FBBF24] hover:bg-amber-400 text-stone-950 font-black text-sm flex items-center justify-center gap-1.5 shadow-sm transition-all active:scale-[0.99] cursor-pointer"
                  >
                    <Flame className="w-4 h-4 fill-stone-950" />
                    <span>Ver salas participantes da Black</span>
                    <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                  </button>

                  <div className="flex items-center justify-center gap-4 pt-0.5">
                    {activeCampaign.rulesText && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsCampaignRulesOpen(true);
                        }}
                        className="py-1 text-xs font-bold text-[#FBBF24] hover:text-amber-300 underline underline-offset-4 inline-flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Ver regulamento</span>
                      </button>
                    )}

                    {activeCampaign.rulesText && (
                      <span className="text-stone-700 text-xs">•</span>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleClose();
                      }}
                      className="py-1 text-xs font-semibold text-stone-400 hover:text-white transition-colors cursor-pointer"
                    >
                      Continuar navegando
                    </button>
                  </div>
                </div>
              ) : (
                <div className="p-4 sm:p-5 bg-white space-y-3">
                  <div className="flex items-center justify-center gap-3 text-[11px] font-semibold text-stone-600">
                    <span className="flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      Cancele quando quiser
                    </span>
                    <span className="text-stone-300">•</span>
                    <span className="flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      Use, doe ou negocie
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setStep("plans")}
                    className="w-full h-11 sm:h-12 rounded-xl bg-[#BF4B24] hover:bg-[#a63f1d] text-white font-bold text-sm flex items-center justify-center gap-1.5 shadow-sm transition-all active:scale-[0.99] cursor-pointer"
                  >
                    <span>Conhecer os planos</span>
                    <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClose();
                    }}
                    className="w-full py-1.5 text-xs font-semibold text-stone-400 hover:text-stone-600 transition-colors cursor-pointer"
                  >
                    Continuar navegando
                  </button>
                </div>
              )}
            </div>
          )}

          {step === "plans" && (
            <div className="flex flex-col max-h-[86vh]">
              <div className="px-5 pt-4 pb-3.5 bg-[#FAF7F5] border-b border-stone-200/80">
                <button
                  type="button"
                  onClick={() => setStep("banner")}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-900 mb-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Voltar
                </button>

                <h3 className="text-base sm:text-lg font-bold text-stone-900">
                  Planos Fusion Pass+
                </h3>
                <p className="text-xs text-stone-500">
                  Escolha a categoria de sala e o pacote de horas:
                </p>

                <div className="grid grid-cols-3 gap-1.5 bg-stone-200/70 p-1 rounded-xl mt-3">
                  {(
                    [
                      { id: "start", label: "Salas Basic" },
                      { id: "vip", label: "Salas VIP" },
                      { id: "master", label: "Salas Premium" },
                    ] as const
                  ).map((t) => {
                    const active = selectedTier === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelectedTier(t.id)}
                        className={`py-2 px-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                          active
                            ? "bg-white text-[#BF4B24] shadow-2xs"
                            : "text-stone-600 hover:text-stone-900"
                        }`}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 sm:p-5 overflow-y-auto space-y-2.5 bg-white flex-1">
                <div className="flex items-center justify-between text-[11px] text-stone-500 font-medium">
                  <span>
                    {selectedTier === "master"
                      ? "Libera todas as salas (Premium, VIP e Basic)"
                      : selectedTier === "vip"
                        ? "Libera salas VIP e Basic"
                        : "Libera salas Basic"}
                  </span>
                  <span className="text-stone-700 font-semibold">
                    Ciclo de 30 dias
                  </span>
                </div>

                {loadingPkgs ? (
                  <div className="py-10 flex justify-center">
                    <Loader2 className="w-6 h-6 animate-spin text-[#BF4B24]" />
                  </div>
                ) : (
                  tierPackages.map((pkg, idx) => {
                    const hours = Math.max(1, Number(pkg.hours) || 1);
                    const rawPrice = Number(pkg.price) || 0;
                    const totalPrice =
                      hours > 1 && rawPrice <= 120
                        ? rawPrice * hours
                        : rawPrice;
                    const hourlyRate = totalPrice / hours;

                    const refAvulso = REFERENCE_AVULSO_RATES[selectedTier];
                    const discountPct = Math.max(
                      15,
                      Math.min(
                        41,
                        Math.round(
                          ((refAvulso - hourlyRate) / refAvulso) * 100,
                        ),
                      ),
                    );
                    const isRecommended = hours === 16 || idx === 1;

                    return (
                      <div
                        key={pkg.id || `${pkg.tier}-${hours}`}
                        onClick={() => handleSelectPackageToBuy(pkg)}
                        className={`p-3.5 sm:p-4 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                          isRecommended
                            ? "border-[#BF4B24] bg-[#FAF7F5]/60"
                            : "border-stone-200 hover:border-stone-300 bg-white"
                        }`}
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-sm sm:text-base font-bold text-stone-900">
                              {hours} horas
                            </span>
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                              {discountPct}% OFF
                            </span>
                            {isRecommended && (
                              <span className="text-[10px] font-bold text-[#BF4B24] bg-[#BF4B24]/10 px-2 py-0.5 rounded-md">
                                Mais escolhido
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-stone-500 tabular-nums">
                            <span className="line-through text-stone-400 mr-1.5">
                              R$ {formatBRL(refAvulso)}/h
                            </span>
                            por{" "}
                            <strong className="text-stone-900 font-bold">
                              R$ {formatBRL(hourlyRate)}/h
                            </strong>
                          </div>
                          <p className="text-[11px] text-stone-400 tabular-nums">
                            Total do pacote: R$ {formatBRL(totalPrice)}
                          </p>
                        </div>

                        <button
                          type="button"
                          className="px-4 py-2 rounded-xl bg-[#BF4B24] hover:bg-[#a63f1d] text-white font-bold text-xs shrink-0 transition-colors"
                        >
                          Escolher
                        </button>
                      </div>
                    );
                  })
                )}

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowRulesDetails((prev) => !prev)}
                    className="w-full p-3 rounded-xl bg-[#FAF7F5] border border-stone-200/80 flex items-center justify-between text-xs font-semibold text-stone-700 hover:text-stone-900 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      <HelpCircle className="w-3.5 h-3.5 text-[#BF4B24]" />
                      Como funcionam o prazo, cancelamento e sobras de horas?
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-stone-400 transition-transform duration-200 ${
                        showRulesDetails ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  {showRulesDetails && (
                    <div className="mt-1.5 p-3.5 rounded-xl bg-[#FAF7F5]/70 border border-stone-200/60 space-y-2.5 text-[11px] text-stone-600 leading-relaxed animate-in fade-in duration-150">
                      <div className="flex items-start gap-2">
                        <Unlock className="w-3.5 h-3.5 text-[#BF4B24] shrink-0 mt-0.5" />
                        <p>
                          <strong className="text-stone-900">
                            Liberdade total:
                          </strong>{" "}
                          cancele ou altere seu plano quando quiser, sem multa e
                          sem fidelidade.
                        </p>
                      </div>
                      <div className="flex items-start gap-2">
                        <CalendarClock className="w-3.5 h-3.5 text-[#BF4B24] shrink-0 mt-0.5" />
                        <p>
                          <strong className="text-stone-900">
                            30 dias para utilizar:
                          </strong>{" "}
                          suas horas entram na hora na carteira digital e ficam
                          ativas por 30 dias.
                        </p>
                      </div>
                      <div className="flex items-start gap-2">
                        <ArrowLeftRight className="w-3.5 h-3.5 text-[#BF4B24] shrink-0 mt-0.5" />
                        <p>
                          <strong className="text-stone-900">
                            Não usou tudo no mês?
                          </strong>{" "}
                          Dentro dos 30 dias, você pode doar ou negociar suas
                          horas disponíveis com outros profissionais da Fusion.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="px-5 py-3 bg-stone-50 border-t border-stone-200/80 flex items-center justify-between text-xs">
                <span className="text-stone-500 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  Créditos liberados na hora
                </span>
                <span className="text-[11px] text-stone-400 font-medium">
                  Sem taxa de adesão
                </span>
              </div>
            </div>
          )}

          {step === "checkout" && selectedPkg && (
            <div className="flex flex-col max-h-[88vh]">
              <div className="px-5 pt-4 pb-3.5 bg-[#FAF7F5] border-b border-stone-200/80">
                <button
                  type="button"
                  onClick={() => {
                    setStep("plans");
                    setPaymentId(null);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-900 mb-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Trocar pacote
                </button>

                <div className="flex items-center justify-between pr-6">
                  <div>
                    <span className="text-[10px] font-bold uppercase text-[#BF4B24]">
                      Assinatura Fusion Pass+
                    </span>
                    <h3 className="text-sm sm:text-base font-bold text-stone-900">
                      Pacote {checkoutHours}h •{" "}
                      {formatTierName(normalizeTier(selectedPkg.tier))}
                    </h3>
                  </div>
                  <div className="text-right tabular-nums">
                    <span className="text-base font-bold text-stone-900 block">
                      R$ {formatBRL(checkoutTotalPrice)}
                    </span>
                    <span className="text-[11px] text-emerald-700 font-semibold">
                      R$ {formatBRL(checkoutHourlyRate)}/h
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-4 sm:p-5 overflow-y-auto space-y-3.5 bg-white flex-1">
                <div className="p-3.5 rounded-2xl bg-[#FAF7F5] border border-[#BF4B24]/20 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#BF4B24]">
                    Benefícios garantidos na sua assinatura
                  </p>

                  <div className="grid grid-cols-1 gap-2 text-xs text-stone-700">
                    <div className="flex items-start gap-2">
                      <Unlock className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <p className="leading-snug">
                        <strong className="text-stone-900">
                          Cancele quando quiser:
                        </strong>{" "}
                        sem fidelidade, sem multa e com controle total pelo seu
                        painel.
                      </p>
                    </div>

                    <div className="flex items-start gap-2">
                      <CalendarClock className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <p className="leading-snug">
                        <strong className="text-stone-900">
                          30 dias para utilizar:
                        </strong>{" "}
                        seus créditos entram na hora e valem por 30 dias
                        corridos.
                      </p>
                    </div>

                    <div className="flex items-start gap-2">
                      <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <p className="leading-snug">
                        <strong className="text-stone-900">
                          Flexibilidade para doar ou negociar:
                        </strong>{" "}
                        se não usar todas as horas no período, você pode doá-las
                        ou negociá-las com outros profissionais.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 bg-stone-100 p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setBillingType("PIX");
                      setPaymentId(null);
                    }}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      billingType === "PIX"
                        ? "bg-white text-[#BF4B24] shadow-2xs"
                        : "text-stone-600 hover:text-stone-900"
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    PIX
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBillingType("CREDIT_CARD");
                      setPaymentId(null);
                    }}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      billingType === "CREDIT_CARD"
                        ? "bg-white text-[#BF4B24] shadow-2xs"
                        : "text-stone-600 hover:text-stone-900"
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    Cartão
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <Label className="text-[11px] font-semibold text-stone-600">
                      CPF *
                    </Label>
                    <Input
                      value={customerCpf}
                      onChange={(e) => setCustomerCpf(e.target.value)}
                      placeholder="000.000.000-00"
                      className="mt-1 h-9 text-xs border-stone-200"
                    />
                  </div>
                  <div>
                    <Label className="text-[11px] font-semibold text-stone-600">
                      CEP
                    </Label>
                    <Input
                      value={customerCep}
                      onChange={(e) => setCustomerCep(e.target.value)}
                      placeholder="59000-000"
                      className="mt-1 h-9 text-xs border-stone-200"
                    />
                  </div>
                </div>

                {billingType === "CREDIT_CARD" && (
                  <div className="space-y-2.5">
                    {userProfile?.cc_token && (
                      <div className="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF7F5] border border-[#BF4B24]/25 text-xs">
                        <div>
                          <span className="font-bold text-stone-900 block">
                            Cartão salvo ({userProfile.cc_brand || "Cartão"}{" "}
                            •••• {userProfile.cc_last4})
                          </span>
                        </div>
                        <input
                          type="checkbox"
                          checked={useSavedCard}
                          onChange={(e) => setUseSavedCard(e.target.checked)}
                          className="h-4 w-4 accent-[#BF4B24] rounded cursor-pointer"
                        />
                      </div>
                    )}

                    {(!useSavedCard || !userProfile?.cc_token) && (
                      <div className="space-y-2">
                        <div>
                          <Label className="text-[11px] font-semibold text-stone-600">
                            Nome no cartão
                          </Label>
                          <Input
                            value={holderName}
                            onChange={(e) => setHolderName(e.target.value)}
                            placeholder="Como está no cartão"
                            className="mt-1 h-9 text-xs border-stone-200"
                          />
                        </div>
                        <div>
                          <Label className="text-[11px] font-semibold text-stone-600">
                            Número do cartão
                          </Label>
                          <Input
                            value={cardNumber}
                            onChange={(e) => setCardNumber(e.target.value)}
                            placeholder="0000 0000 0000 0000"
                            className="mt-1 h-9 text-xs border-stone-200"
                          />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <Label className="text-[11px] font-semibold text-stone-600">
                              Mês
                            </Label>
                            <Input
                              value={expiryMonth}
                              onChange={(e) => setExpiryMonth(e.target.value)}
                              placeholder="08"
                              maxLength={2}
                              className="mt-1 h-9 text-xs border-stone-200"
                            />
                          </div>
                          <div>
                            <Label className="text-[11px] font-semibold text-stone-600">
                              Ano
                            </Label>
                            <Input
                              value={expiryYear}
                              onChange={(e) => setExpiryYear(e.target.value)}
                              placeholder="2029"
                              maxLength={4}
                              className="mt-1 h-9 text-xs border-stone-200"
                            />
                          </div>
                          <div>
                            <Label className="text-[11px] font-semibold text-stone-600">
                              CVV
                            </Label>
                            <Input
                              value={ccv}
                              onChange={(e) => setCcv(e.target.value)}
                              placeholder="123"
                              maxLength={4}
                              className="mt-1 h-9 text-xs border-stone-200"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {billingType === "PIX" && pixQrCode && (
                  <div className="p-3.5 rounded-xl bg-[#FAF7F5] border border-[#BF4B24]/25 flex flex-col items-center text-center space-y-2.5">
                    <img
                      src={`data:image/png;base64,${pixQrCode}`}
                      alt="QR Code PIX"
                      className="w-36 h-36 rounded-lg border border-stone-200 bg-white p-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (pixCopyPaste) {
                          navigator.clipboard.writeText(pixCopyPaste);
                          toast({ title: "Código PIX copiado!" });
                        }
                      }}
                      className="w-full h-9 rounded-lg bg-white border border-stone-300 hover:bg-stone-50 text-stone-800 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5 text-[#BF4B24]" />
                      Copiar PIX Copia e Cola
                    </button>
                    <button
                      type="button"
                      disabled={checkingPix}
                      onClick={() => checkPixPaymentStatus(true)}
                      className="w-full h-9 rounded-lg bg-[#BF4B24] hover:bg-[#a63f1d] disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {checkingPix ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      Já paguei, verificar agora
                    </button>
                    <p className="text-[11px] text-[#BF4B24] font-semibold flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Aguardando pagamento...
                    </p>
                  </div>
                )}

                {!paymentId && (
                  <button
                    type="button"
                    disabled={processingPayment}
                    onClick={handleProcessSubscription}
                    className="w-full h-11 rounded-xl bg-[#BF4B24] hover:bg-[#a63f1d] disabled:opacity-60 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                  >
                    {processingPayment ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Processando...
                      </>
                    ) : billingType === "PIX" ? (
                      `Gerar PIX • R$ ${formatBRL(checkoutTotalPrice)}`
                    ) : (
                      `Confirmar Assinatura • R$ ${formatBRL(checkoutTotalPrice)}`
                    )}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
