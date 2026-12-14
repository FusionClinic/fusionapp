"use client";

import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import {
  sendBookingNotificationEmails,
  sendPaymentNotificationEmails,
} from "@/app/actions/send-email";
import {
  computeWalletBalancesFIFO,
  selectCreditTierForBooking,
  resolveCreditHourlyValueBRL,
  normalizeCreditTier,
} from "@/utils/wallet-ledger";
import {
  extractDateKeyFromException,
  getBrazilNationalHolidayName,
  isBookingSlotBlockedByHoliday,
  isRoomHolidayClosedOnDate,
} from "@/utils/brazil-holidays";
import {
  CampaignRulesModal,
  extractCampaignRulesText,
} from "@/components/campaign-rules-modal";
import { ptBR } from "date-fns/locale";
import {
  format,
  addMonths,
  isSameDay,
  startOfToday,
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval,
  isBefore,
  isSameMonth,
  parseISO,
} from "date-fns";
import {
  ArrowLeft,
  Heart,
  MapPin,
  Users,
  Star,
  Wifi,
  Monitor,
  Coffee,
  Wind,
  Car,
  ShieldCheck,
  Calendar as CalendarIcon,
  AlertCircle,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Printer,
  Loader2,
  Grid,
  Share,
  Shield,
  MessageSquare,
  Lock,
  Unlock,
  User,
  Check,
  BadgeCheck,
  Clock,
  Building2,
  ArrowRight,
  TrendingDown,
  Tag,
  CalendarClock,
  ArrowLeftRight,
  Sparkles,
  Flame,
  FileText,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
  CheckoutModal,
  CheckoutSummary,
  CardData,
  CampaignCheckoutInfo,
} from "@/components/checkout-modal";
import { useMobileBack } from "@/hooks/use-mobile-back";

const AMENITIES_LIST = [
  { id: "wifi", label: "Wi-Fi de alta velocidade", icon: Wifi },
  { id: "tv", label: 'Smart TV 65" com HDMI', icon: Monitor },
  { id: "coffee", label: "Café e água cortesia", icon: Coffee },
  { id: "ac", label: "Ambiente climatizado", icon: Wind },
  { id: "printer", label: "Impressora disponível", icon: Printer },
  { id: "parking", label: "Estacionamento no local", icon: Car },
  { id: "security", label: "Portaria e segurança", icon: ShieldCheck },
];

export interface RoomDetailProps {
  roomId?: string | any;
  room?: any;
  onBack: () => void;
  onNavigateToProfile?: () => void;
  initialModality?: "hora" | "turno" | "fixo";
  onNavigateToChat?: () => void;
  onOpenFusionPass?: (tier?: string, hours?: number | null) => void;
}

const normalizeSlotLabel = (h: string): string => {
  if (!h || typeof h !== "string") return "";
  const parts = h.split("-");
  const rawStart = parts[0].trim().replace("h", ":");
  const hourNumber = parseInt(rawStart.split(":")[0], 10);
  if (isNaN(hourNumber)) return "";
  const formattedHour = hourNumber.toString().padStart(2, "0");
  return `${formattedHour}:00 - ${formattedHour}:50`;
};

const parseSlotDateHelper = (dateStr: string, timeStr: string): Date => {
  const cleanTime = timeStr.trim().replace("h", ":");
  const parts = cleanTime.split(":");
  const hh = parseInt(parts[0], 10);
  const mm = parts[1] ? parseInt(parts[1].substring(0, 2), 10) : 0;
  const [year, month, day] = dateStr.split("-").map(Number);
  const dateObj = new Date(year, month - 1, day, hh, mm, 0);
  if (isNaN(dateObj.getTime())) {
    throw new Error(`Data inválida gerada: ${timeStr} em ${dateStr}`);
  }
  return dateObj;
};

function isDateAndHourBlockedByContract(
  dateStr: string,
  dayOfWeek: number,
  hourNum: number,
  contracts: any[],
): boolean {
  if (!Array.isArray(contracts) || contracts.length === 0) return false;

  for (const c of contracts) {
    if (!c || c.status === "cancelled" || c.status === "expired") continue;

    if (c.contract_type === "monthly_exclusive" && c.allow_sublease === true) {
      continue;
    }

    const startIso = c.start_date ? String(c.start_date).slice(0, 10) : null;
    const endIso = c.end_date ? String(c.end_date).slice(0, 10) : null;
    if (startIso && dateStr < startIso) continue;
    if (endIso && dateStr > endIso) continue;

    if (c.contract_type === "monthly_exclusive" && !c.allow_sublease) {
      return true;
    }

    let sched = c.schedule_config;
    if (typeof sched === "string") {
      try {
        sched = JSON.parse(sched);
      } catch {
        sched = {};
      }
    }
    if (!sched || typeof sched !== "object") continue;

    if (Array.isArray(sched.scheduleRules) && sched.scheduleRules.length > 0) {
      const matchedRule = sched.scheduleRules.some((rule: any) => {
        if (Number(rule.dayOfWeek) !== dayOfWeek) return false;
        const sH = Number(rule.startHour ?? 8);
        const eH = Number(rule.endHour ?? 20);
        return hourNum >= sH && hourNum < eH;
      });
      if (matchedRule) return true;
      continue;
    }

    if (sched.day_hours && typeof sched.day_hours === "object") {
      const dayArr = sched.day_hours[String(dayOfWeek)];
      if (Array.isArray(dayArr) && dayArr.length > 0) {
        if (dayArr.map(Number).includes(hourNum)) return true;
        continue;
      }
    }

    const legacyDays = Array.isArray(sched.daysOfWeek)
      ? sched.daysOfWeek.map(Number)
      : [];
    if (legacyDays.includes(dayOfWeek)) {
      const sH = Number(sched.startHour ?? 8);
      const eH = Number(sched.endHour ?? 20);
      if (hourNum >= sH && hourNum < eH) return true;
    }
  }

  return false;
}

export function RoomDetail(props: RoomDetailProps) {
  const {
    onBack,
    onNavigateToProfile,
    initialModality = "hora",
    onNavigateToChat,
    onOpenFusionPass,
  } = props;

  const rawInput = props.roomId || props.room;
  const targetRoomId: string | null =
    typeof rawInput === "object" ? rawInput?.id || null : rawInput || null;
  const preselectedDateStr: string | null =
    typeof props.room?.preselectedDate === "string"
      ? props.room.preselectedDate
      : null;
  const preselectedSlotStr: string | null =
    typeof props.room?.preselectedSlot === "string"
      ? props.room.preselectedSlot
      : null;

  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const { toast } = useToast();

  const today = useMemo(() => startOfToday(), []);

  const initialTargetDate = useMemo(() => {
    if (preselectedDateStr) {
      const parsed = new Date(`${preselectedDateStr}T12:00:00`);
      if (
        !isNaN(parsed.getTime()) &&
        (!isBefore(parsed, today) || isSameDay(parsed, today))
      ) {
        return parsed;
      }
    }
    return today;
  }, [preselectedDateStr, today]);

  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [roomData, setRoomData] = useState<any>(null);
  const [activeTab, setActiveTab] = useState<"hora" | "turno" | "fixo">("hora");

  const [selectedDate, setSelectedDate] = useState<Date>(initialTargetDate);
  const [selectedSlots, setSelectedSlots] = useState<string[]>([]);
  const [currentMonthView, setCurrentMonthView] = useState<Date>(
    startOfMonth(initialTargetDate),
  );

  const [roomCampaigns, setRoomCampaigns] = useState<any[]>([]);
  const [rulesModalData, setRulesModalData] = useState<{
    name: string;
    rulesText: string;
    badgeText?: string | null;
  } | null>(null);

  const hasAppliedPreselectedSlotRef = useRef<boolean>(false);
  const bookingConfirmedRef = useRef<boolean>(false);
  const bookingSectionRef = useRef<HTMLDivElement>(null);
  const fusionPassCardRef = useRef<HTMLDivElement>(null);
  const checkoutSummaryRef = useRef<any>(null);
  const lightboxRef = useRef<HTMLDivElement>(null);

  const [roomBookings, setRoomBookings] = useState<any[]>([]);
  const [roomContracts, setRoomContracts] = useState<any[]>([]);
  const [highlightSchedule, setHighlightSchedule] = useState(false);

  const [selectedShift, setSelectedShift] = useState<
    "morning" | "afternoon" | "night" | null
  >(null);
  const [selectedDays, setSelectedDays] = useState<number[]>([]);

  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [checkoutSummary, setCheckoutSummary] =
    useState<CheckoutSummary | null>(null);
  const [pixQrCode, setPixQrCode] = useState<string | null>(null);
  const [pixCopyPaste, setPixCopyPaste] = useState<string | null>(null);
  const [activeBookingId, setActiveBookingId] = useState<string | null>(null);

  const [isFavorited, setIsFavorited] = useState(false);
  const [isFavoriteLoading, setIsFavoriteLoading] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [isAllPhotosOpen, setIsAllPhotosOpen] = useState(false);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [currentPhotoIndex, setCurrentPhotoIndex] = useState(0);

  const [reviews, setReviews] = useState<any[]>([]);
  const [loadingReviews, setLoadingReviews] = useState(true);
  const [reviewFilter, setReviewFilter] = useState<number>(0);

  const [packages, setPackages] = useState<any[]>([]);
  const [selectedPkgHours, setSelectedPkgHours] = useState<number | null>(null);
  const [isPassDetailsExpanded, setIsPassDetailsExpanded] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [currentTime, setCurrentTime] = useState<number>(() => Date.now());

  const fetchRoomBookings = useCallback(async () => {
    if (!roomData?.id) return;
    try {
      const res = await fetch(
        `/api/bookings/calculate?roomId=${roomData.id}&_t=${Date.now()}`,
        { cache: "no-store" },
      );
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json.bookings)) {
          setRoomBookings(json.bookings);
        }
        if (Array.isArray(json.contracts)) {
          setRoomContracts(json.contracts);
          return;
        }
      }
    } catch (e) {
      console.error("Fallback para busca direta de reservas:", e);
    }

    const [bookingsRes, contractsRes] = await Promise.all([
      supabase
        .from("bookings")
        .select(
          "id, start_time, end_time, status, created_at, asaas_payment_id, user_id, contract_id, booking_origin",
        )
        .eq("room_id", roomData.id)
        .not("status", "in", "(cancelled,payment_expired,payment_failed)"),
      supabase
        .from("room_contracts")
        .select(
          "id, room_id, specialist_id, specialist_name, contract_type, status, start_date, end_date, allow_sublease, schedule_config",
        )
        .eq("room_id", roomData.id)
        .in("status", ["active", "pending_signature"]),
    ]);
    if (!bookingsRes.error && bookingsRes.data) {
      setRoomBookings(bookingsRes.data);
    }
    if (!contractsRes.error && contractsRes.data) {
      setRoomContracts(contractsRes.data);
    }
  }, [roomData?.id, supabase]);

  const handleCheckoutClose = useCallback(async () => {
    setIsCheckoutOpen(false);
    if (bookingConfirmedRef.current) {
      setCheckoutSummary(null);
      setSelectedSlots([]);
      setPixQrCode(null);
      setPixCopyPaste(null);
      setActiveBookingId(null);
      await fetchRoomBookings();
      return;
    }

    const summary = checkoutSummaryRef.current;
    if (summary && summary.lockIds) {
      const lockIds = summary.lockIds;
      const supabaseClient = createClient();
      const { data: checkBookings } = await supabaseClient
        .from("bookings")
        .select("id, status, asaas_payment_id")
        .in("id", lockIds);

      const pendingIds =
        checkBookings
          ?.filter(
            (b: any) => b.status === "pending_payment" && !b.asaas_payment_id,
          )
          .map((b: any) => b.id) || [];

      if (pendingIds.length > 0) {
        setRoomBookings((prevBookings: any[]) =>
          prevBookings.filter((b: any) => !pendingIds.includes(b.id)),
        );
        await supabaseClient.from("bookings").delete().in("id", pendingIds);
      }
    }
    setCheckoutSummary(null);
    await fetchRoomBookings();
  }, [fetchRoomBookings]);

  useMobileBack(isCheckoutOpen, handleCheckoutClose, "checkout-modal");
  useMobileBack(
    isAllPhotosOpen,
    () => setIsAllPhotosOpen(false),
    "galeria-fotos",
  );
  useMobileBack(
    isLightboxOpen,
    () => setIsLightboxOpen(false),
    "foto-ampliada",
  );
  useMobileBack(
    showProfileModal,
    () => setShowProfileModal(false),
    "modal-perfil-incompleto",
  );

  useEffect(() => {
    setSelectedDate(initialTargetDate);
    setCurrentMonthView(startOfMonth(initialTargetDate));
    hasAppliedPreselectedSlotRef.current = false;
  }, [targetRoomId, initialTargetDate, preselectedSlotStr]);

  useEffect(() => {
    checkoutSummaryRef.current = checkoutSummary;
  }, [checkoutSummary]);

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  const fetchRoomCampaigns = useCallback(async () => {
    if (!targetRoomId) return;
    try {
      const { data } = await supabase
        .from("coupons")
        .select("*")
        .eq("is_active", true);
      if (!data) return;

      const now = new Date();
      const validCampaigns = data.filter((c: any) => {
        if (c.valid_until && new Date(c.valid_until) < now) return false;
        if (c.max_uses && Number(c.current_uses || 0) >= Number(c.max_uses))
          return false;
        if (
          Array.isArray(c.valid_room_ids) &&
          c.valid_room_ids.length > 0 &&
          !c.valid_room_ids.includes(targetRoomId)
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
        const showOnCal =
          typeof c.show_on_calendar === "boolean"
            ? c.show_on_calendar
            : Boolean(rules?.show_on_calendar);
        return showOnCal;
      });
      setRoomCampaigns(validCampaigns);
    } catch (e) {
      console.error("Erro ao buscar campanhas da sala:", e);
    }
  }, [targetRoomId, supabase]);

  useEffect(() => {
    fetchRoomCampaigns();
  }, [fetchRoomCampaigns]);

  const getCampaignForDateAndHour = useCallback(
    (dateObj: Date, hourNum?: number) => {
      if (roomCampaigns.length === 0) return null;
      const dateIso = format(dateObj, "yyyy-MM-dd");
      const dow = dateObj.getDay();
      const dowKey = String(dow);

      for (const camp of roomCampaigns) {
        if (
          camp.valid_until &&
          dateIso > String(camp.valid_until).slice(0, 10)
        ) {
          continue;
        }
        let rules = camp.schedule_rules;
        if (typeof rules === "string") {
          try {
            rules = JSON.parse(rules);
          } catch {
            rules = null;
          }
        }
        if (
          rules?.start_date &&
          dateIso < String(rules.start_date).slice(0, 10)
        ) {
          continue;
        }

        let eligibleHoursForDay: number[] = [];
        if (rules?.enabled) {
          if (rules.day_hours && typeof rules.day_hours === "object") {
            const rawDayArr = rules.day_hours[dowKey];
            eligibleHoursForDay = Array.isArray(rawDayArr)
              ? rawDayArr.map(Number).filter((n: number) => !isNaN(n))
              : [];
            if (eligibleHoursForDay.length === 0) {
              continue;
            }
            if (
              hourNum !== undefined &&
              !eligibleHoursForDay.includes(hourNum)
            ) {
              continue;
            }
          } else {
            if (
              Array.isArray(rules.days_of_week) &&
              rules.days_of_week.length > 0 &&
              !rules.days_of_week.map(Number).includes(dow)
            ) {
              continue;
            }
            if (
              hourNum !== undefined &&
              Array.isArray(rules.allowed_hours) &&
              rules.allowed_hours.length > 0 &&
              !rules.allowed_hours.map(Number).includes(hourNum)
            ) {
              continue;
            }
            eligibleHoursForDay = Array.isArray(rules.allowed_hours)
              ? rules.allowed_hours.map(Number)
              : [];
          }
        }

        const discountVal = Number(camp.discount_value || 0);
        const badgeText =
          camp.type === "percentage"
            ? `-${discountVal}%`
            : camp.type === "fixed"
              ? `-R$${discountVal}`
              : "BOGO";

        return {
          coupon: camp,
          campaignName:
            camp.campaign_name || rules?.campaign_name || `Cupom ${camp.code}`,
          code: camp.code,
          type: camp.type,
          discountValue: discountVal,
          badgeText,
          eligibleHoursForDay,
          rulesText: extractCampaignRulesText(camp),
          autoApply:
            typeof camp.auto_apply === "boolean"
              ? camp.auto_apply
              : rules?.auto_apply !== false,
        };
      }
      return null;
    },
    [roomCampaigns],
  );

  const firstRoomCampaignWithRules = useMemo(() => {
    for (const camp of roomCampaigns) {
      const rulesText = extractCampaignRulesText(camp);
      if (rulesText) {
        let parsed = camp.schedule_rules;
        if (typeof parsed === "string") {
          try {
            parsed = JSON.parse(parsed);
          } catch {
            parsed = null;
          }
        }
        const discountVal = Number(camp.discount_value || 0);
        const badgeText =
          camp.type === "percentage"
            ? `-${discountVal}% OFF`
            : camp.type === "fixed"
              ? `-R$ ${discountVal} OFF`
              : null;
        return {
          name:
            camp.campaign_name || parsed?.campaign_name || `Cupom ${camp.code}`,
          rulesText,
          badgeText,
        };
      }
    }
    return null;
  }, [roomCampaigns]);

  const isSlotBooked = useCallback(
    (slotKey: string) => {
      try {
        const [dateStr, timeStr] = slotKey.split("|");
        const parts = timeStr.split(" - ");
        const startSlotStr = parts[0];
        const endSlotStr = parts[1] || parts[0];
        const slotStartObj = parseSlotDateHelper(dateStr, startSlotStr);
        const slotStart = slotStartObj.getTime();
        const rawSlotEnd = parseSlotDateHelper(dateStr, endSlotStr).getTime();
        const slotEnd =
          rawSlotEnd > slotStart ? rawSlotEnd : slotStart + 50 * 60 * 1000;
        const slotHour = slotStartObj.getHours();
        const slotDow = slotStartObj.getDay();

        if (
          isDateAndHourBlockedByContract(
            dateStr,
            slotDow,
            slotHour,
            roomContracts,
          )
        ) {
          return true;
        }

        return roomBookings.some((b: any) => {
          if (
            b.status === "cancelled" ||
            b.status === "rejected" ||
            b.status === "payment_expired" ||
            b.status === "payment_failed"
          ) {
            return false;
          }
          const isFromContract = Boolean(
            b.contract_id ||
            (b.booking_origin &&
              String(b.booking_origin).startsWith("contract")),
          );
          if (
            !isFromContract &&
            (b.status === "pending_payment" || b.status === "pending") &&
            b.created_at
          ) {
            const lockTime = new Date(b.created_at).getTime();
            const now = currentTime;
            if (!b.asaas_payment_id && now - lockTime > 6 * 60 * 1000) {
              return false;
            }
            if (b.asaas_payment_id && now - lockTime > 30 * 60 * 1000) {
              return false;
            }
          }
          const bStart = new Date(b.start_time).getTime();
          const rawBEnd = new Date(b.end_time).getTime();
          const bEnd = rawBEnd > bStart ? rawBEnd : bStart + 50 * 60 * 1000;
          return slotStart < bEnd && slotEnd > bStart;
        });
      } catch {
        return false;
      }
    },
    [roomBookings, roomContracts, currentTime],
  );

  const isSlotPast = useCallback(
    (slotKey: string) => {
      try {
        const [dateStr, timeStr] = slotKey.split("|");
        const startSlotStr = timeStr.split(" - ")[0];
        const slotStart = parseSlotDateHelper(dateStr, startSlotStr).getTime();
        return slotStart < currentTime;
      } catch {
        return true;
      }
    },
    [currentTime],
  );

  const selectedDateHolidayName = useMemo(
    () => getBrazilNationalHolidayName(selectedDate),
    [selectedDate],
  );

  const isSelectedDateClosedHoliday = useMemo(
    () => isRoomHolidayClosedOnDate(roomData?.availability, selectedDate),
    [roomData?.availability, selectedDate],
  );

  const availableSlots = useMemo<string[]>(() => {
    if (!roomData || activeTab !== "hora") return [];
    const selectedDateStr = format(selectedDate, "yyyy-MM-dd");
    if (
      Array.isArray(roomData.blocked_dates) &&
      roomData.blocked_dates.includes(selectedDateStr)
    ) {
      return [];
    }

    let avail = roomData.availability;
    if (typeof avail === "string") {
      try {
        avail = JSON.parse(avail);
      } catch {
        avail = null;
      }
    }

    const dayOfWeek = selectedDate.getDay();
    let baseSlots: string[] = [];
    let partialBlockedSlots: string[] = [];

    if (avail) {
      const weekConfig = Array.isArray(avail.weekConfig)
        ? avail.weekConfig
        : [];
      const exceptions = Array.isArray(avail.exceptions)
        ? avail.exceptions
        : [];

      if (exceptions.length > 0) {
        const exception = exceptions.find(
          (e: any) => extractDateKeyFromException(e?.date) === selectedDateStr,
        );
        if (exception) {
          if (exception.type === "block" && exception.isFullDay) return [];
          if (exception.type === "block" && !exception.isFullDay) {
            partialBlockedSlots = (
              Array.isArray(exception.hours) ? exception.hours : []
            )
              .map((h: string) => normalizeSlotLabel(h))
              .filter(Boolean);
          }
          if (exception.type === "extra") {
            const extraHours: string[] = (
              Array.isArray(exception.hours) ? exception.hours : []
            )
              .map((h: string) => normalizeSlotLabel(h))
              .filter(Boolean);
            return extraHours;
          }
        }
      }

      if (getBrazilNationalHolidayName(selectedDate)) {
        return [];
      }

      const configForDay = weekConfig.find((c: any) => c?.day === dayOfWeek);
      if (configForDay && configForDay.enabled) {
        if (configForDay.rentalType === "hourly") {
          const hours: string[] = Array.isArray(configForDay.availableHours)
            ? configForDay.availableHours
            : [];
          baseSlots = hours
            .map((h: string) => normalizeSlotLabel(h))
            .filter(Boolean);
        } else {
          const shifts: string[] = Array.isArray(configForDay.selectedShifts)
            ? configForDay.selectedShifts
            : [];
          if (shifts.includes("morning"))
            baseSlots.push(
              "08:00 - 08:50",
              "09:00 - 09:50",
              "10:00 - 10:50",
              "11:00 - 11:50",
            );
          if (shifts.includes("afternoon"))
            baseSlots.push(
              "13:00 - 13:50",
              "14:00 - 14:50",
              "15:00 - 15:50",
              "16:00 - 16:50",
              "17:00 - 17:50",
            );
          if (shifts.includes("night"))
            baseSlots.push(
              "18:00 - 18:50",
              "19:00 - 19:50",
              "20:00 - 20:50",
              "21:00 - 21:50",
            );
        }
      }
    } else if (getBrazilNationalHolidayName(selectedDate)) {
      return [];
    }

    if (partialBlockedSlots.length > 0) {
      baseSlots = baseSlots.filter(
        (s: string) => !partialBlockedSlots.includes(s),
      );
    }

    const slotSet = new Set<string>(baseSlots);
    for (let h = 8; h <= 21; h++) {
      if (
        isDateAndHourBlockedByContract(
          selectedDateStr,
          dayOfWeek,
          h,
          roomContracts,
        )
      ) {
        const hh = String(h).padStart(2, "0");
        slotSet.add(`${hh}:00 - ${hh}:50`);
      }
    }

    return Array.from(slotSet).sort();
  }, [roomData, selectedDate, activeTab, roomContracts]);

  const freeSlotsForSelectedDate = useMemo<string[]>(() => {
    const datePrefix = format(selectedDate, "yyyy-MM-dd");
    return availableSlots.filter((slotTime: string) => {
      const slotKey = `${datePrefix}|${slotTime}`;
      return !isSlotBooked(slotKey) && !isSlotPast(slotKey);
    });
  }, [availableSlots, selectedDate, isSlotBooked, isSlotPast]);

  useEffect(() => {
    let isMounted = true;
    async function fetchRoomDetails() {
      if (!targetRoomId) {
        if (isMounted) setLoading(false);
        return;
      }
      if (isMounted) setLoading(true);
      try {
        const { data, error } = await supabase
          .from("rooms")
          .select("*, profiles:host_id(full_name)")
          .eq("id", targetRoomId)
          .single();
        if (error) throw error;
        if (isMounted) {
          setRoomData(data);
          const mods = data.modalities || [];
          if (preselectedSlotStr && mods.includes("hora")) {
            setActiveTab("hora");
          } else if (mods.includes(initialModality)) {
            setActiveTab(initialModality);
          } else if (mods.includes("hora")) {
            setActiveTab("hora");
          } else if (mods.length > 0) {
            setActiveTab(mods[0]);
          }

          const normalizedRoomTier = normalizeCreditTier(data.tier || "start");
          const { data: allActivePkgs } = await supabase
            .from("packages")
            .select("*")
            .eq("active", true)
            .order("hours", { ascending: true });
          const matchingPkgs = (allActivePkgs || []).filter(
            (p: any) => normalizeCreditTier(p.tier) === normalizedRoomTier,
          );

          if (matchingPkgs.length > 0) {
            setPackages(matchingPkgs);
            setSelectedPkgHours(
              matchingPkgs[1]?.hours || matchingPkgs[0]?.hours,
            );
          } else {
            const fallbackByTier =
              normalizedRoomTier === "master"
                ? [
                    { id: "m8", tier: "master", hours: 8, price: 500 },
                    { id: "m16", tier: "master", hours: 16, price: 848.96 },
                  ]
                : normalizedRoomTier === "vip"
                  ? [
                      { id: "v8", tier: "vip", hours: 8, price: 340 },
                      { id: "v16", tier: "vip", hours: 16, price: 658.08 },
                    ]
                  : [
                      { id: "b8", tier: "start", hours: 8, price: 280 },
                      { id: "b16", tier: "start", hours: 16, price: 534.08 },
                    ];
            setPackages(fallbackByTier);
            setSelectedPkgHours(fallbackByTier[1].hours);
          }
        }
      } catch (err) {
        console.error("Erro ao buscar sala:", err);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    fetchRoomDetails();
    return () => {
      isMounted = false;
    };
  }, [targetRoomId, preselectedSlotStr, initialModality, supabase]);

  useEffect(() => {
    if (!roomData?.id) return;
    fetchRoomBookings();
    const pollInterval = setInterval(fetchRoomBookings, 8000);
    const channel = supabase
      .channel(`room_bookings_and_contracts_${roomData.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bookings",
          filter: `room_id=eq.${roomData.id}`,
        },
        () => {
          fetchRoomBookings();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "room_contracts",
          filter: `room_id=eq.${roomData.id}`,
        },
        () => {
          fetchRoomBookings();
        },
      )
      .subscribe();
    return () => {
      clearInterval(pollInterval);
      supabase.removeChannel(channel);
    };
  }, [roomData?.id, supabase, fetchRoomBookings]);

  useEffect(() => {
    async function fetchReviews() {
      if (!targetRoomId) return;
      setLoadingReviews(true);
      try {
        const { data, error } = await supabase
          .from("reviews")
          .select("*, profiles:guest_id(full_name, avatar_url)")
          .eq("room_id", targetRoomId)
          .order("created_at", { ascending: false });
        if (error) throw error;
        setReviews(data || []);
      } catch (error) {
        console.error("Erro ao buscar avaliações:", error);
      } finally {
        setLoadingReviews(false);
      }
    }
    fetchReviews();
  }, [targetRoomId, supabase]);

  useEffect(() => {
    async function checkFavoriteStatus() {
      if (!targetRoomId) return;
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      const { data } = await supabase
        .from("favorites")
        .select("id")
        .eq("user_id", user.id)
        .eq("room_id", targetRoomId)
        .maybeSingle();
      if (data) setIsFavorited(true);
    }
    checkFavoriteStatus();
  }, [targetRoomId, supabase]);

  useEffect(() => {
    if (
      loading ||
      hasAppliedPreselectedSlotRef.current ||
      !roomData ||
      !preselectedSlotStr
    ) {
      return;
    }
    hasAppliedPreselectedSlotRef.current = true;
    const normalizedPreSlot = normalizeSlotLabel(preselectedSlotStr);
    if (!normalizedPreSlot) return;
    if (!availableSlots.includes(normalizedPreSlot)) return;

    const dateStr = format(initialTargetDate, "yyyy-MM-dd");
    const targetSlotKey = `${dateStr}|${normalizedPreSlot}`;
    if (!isSlotBooked(targetSlotKey) && !isSlotPast(targetSlotKey)) {
      setSelectedSlots([targetSlotKey]);
      setHighlightSchedule(true);
      setTimeout(() => setHighlightSchedule(false), 2000);
      setTimeout(() => {
        if (bookingSectionRef.current) {
          bookingSectionRef.current.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }
      }, 200);
    }
  }, [
    loading,
    roomData,
    preselectedSlotStr,
    initialTargetDate,
    availableSlots,
    isSlotBooked,
    isSlotPast,
  ]);

  const parsedAddress = useMemo(() => {
    let addr = roomData?.address_details || {};
    if (typeof addr === "string") {
      try {
        addr = JSON.parse(addr);
      } catch {
        addr = {};
      }
    }
    return addr;
  }, [roomData?.address_details]);

  const pricingData = parsedAddress.pricing || {};

  const getBasePrice = useCallback(() => {
    return Number(pricingData.hourly || 45);
  }, [pricingData.hourly]);

  const getSlotBasePrice = useCallback(
    (slotKey: string) => {
      const commercialRate = Number(pricingData.hourly || 45);
      const afterHoursRate = pricingData.afterHours
        ? Number(pricingData.afterHours)
        : commercialRate;
      const weekendRate = pricingData.weekend
        ? Number(pricingData.weekend)
        : commercialRate;
      if (!slotKey.includes("|")) return commercialRate;
      const [dateStr, slotTime] = slotKey.split("|");
      const dateObj = new Date(`${dateStr}T12:00:00`);
      const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6;
      const startHour = parseInt(slotTime.substring(0, 2), 10);
      const isAfterHours = startHour >= 18 || startHour < 8;
      if (isWeekend) return weekendRate;
      if (isAfterHours) return afterHoursRate;
      return commercialRate;
    },
    [pricingData.hourly, pricingData.afterHours, pricingData.weekend],
  );

  const getSlotPricingDetails = useCallback(
    (slotKey: string) => {
      const basePrice = getSlotBasePrice(slotKey);
      if (!slotKey.includes("|")) {
        return {
          basePrice,
          finalPrice: basePrice,
          discountAmount: 0,
          campaign: null,
        };
      }
      const [dateStr, slotTime] = slotKey.split("|");
      const dateObj = new Date(`${dateStr}T12:00:00`);
      const startHour = parseInt(slotTime.substring(0, 2), 10);
      const campaign = getCampaignForDateAndHour(dateObj, startHour);
      if (!campaign) {
        return {
          basePrice,
          finalPrice: basePrice,
          discountAmount: 0,
          campaign: null,
        };
      }
      let finalPrice = basePrice;
      if (campaign.type === "percentage") {
        finalPrice = Math.max(
          0,
          basePrice * (1 - campaign.discountValue / 100),
        );
      } else if (campaign.type === "fixed") {
        finalPrice = Math.max(0, basePrice - campaign.discountValue);
      }
      return {
        basePrice,
        finalPrice: Number(finalPrice.toFixed(2)),
        discountAmount: Number((basePrice - finalPrice).toFixed(2)),
        campaign,
      };
    },
    [getSlotBasePrice, getCampaignForDateAndHour],
  );

  const selectedSlotsBreakdown = useMemo(
    () => selectedSlots.map((slotKey) => getSlotPricingDetails(slotKey)),
    [selectedSlots, getSlotPricingDetails],
  );

  const totalBaseHourlyCost = useMemo(
    () => selectedSlotsBreakdown.reduce((acc, item) => acc + item.basePrice, 0),
    [selectedSlotsBreakdown],
  );

  const totalHourlyCost = useMemo(
    () =>
      selectedSlotsBreakdown.reduce((acc, item) => acc + item.finalPrice, 0),
    [selectedSlotsBreakdown],
  );

  const totalCampaignDiscountBRL = useMemo(
    () =>
      Math.max(0, Number((totalBaseHourlyCost - totalHourlyCost).toFixed(2))),
    [totalBaseHourlyCost, totalHourlyCost],
  );

  const matchedAutoCampaign = useMemo(
    () =>
      selectedSlotsBreakdown.find((item) => item.campaign?.autoApply)
        ?.campaign || null,
    [selectedSlotsBreakdown],
  );

  const checkoutCampaignInfo = useMemo<CampaignCheckoutInfo | null>(() => {
    if (!matchedAutoCampaign) return null;
    return {
      name: matchedAutoCampaign.campaignName,
      rulesText: matchedAutoCampaign.rulesText,
      badgeText: `${matchedAutoCampaign.badgeText} OFF`,
      discountBRL: totalCampaignDiscountBRL,
    };
  }, [matchedAutoCampaign, totalCampaignDiscountBRL]);

  if (loading) {
    return (
      <div className="fixed inset-0 z-[100] bg-white flex flex-col items-center justify-center p-6 text-center">
        <Loader2 className="h-8 w-8 animate-spin text-[#BF4B24] mb-3" />
        <h2 className="text-base font-bold text-slate-800">
          Carregando detalhes do consultório...
        </h2>
      </div>
    );
  }

  if (!roomData) {
    return (
      <div className="fixed inset-0 z-[100] bg-white flex flex-col items-center justify-center p-6 text-center">
        <AlertCircle className="h-12 w-12 text-slate-300 mb-4" />
        <h2 className="text-xl font-bold text-slate-900 mb-2">
          Sala não encontrada
        </h2>
        <Button
          onClick={onBack}
          className="bg-slate-900 text-white font-bold h-12 px-8 rounded-xl mt-4"
        >
          Voltar
        </Button>
      </div>
    );
  }

  const address = parsedAddress;

  const scrollToBookingSection = () => {
    if (bookingSectionRef.current) {
      bookingSectionRef.current.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      setHighlightSchedule(true);
      setTimeout(() => setHighlightSchedule(false), 1800);
    }
  };

  const handleExpandAndScrollToPass = () => {
    setIsPassDetailsExpanded(true);
    if (fusionPassCardRef.current) {
      fusionPassCardRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  };

  const handleGoToFusionPass = () => {
    const rawTier = String(roomData?.tier || "start")
      .toLowerCase()
      .trim();
    const targetTier =
      rawTier.includes("master") || rawTier.includes("premium")
        ? "master"
        : rawTier.includes("vip")
          ? "vip"
          : "start";
    const targetHours = selectedPkgHours ? Number(selectedPkgHours) : null;
    try {
      sessionStorage.setItem(
        "fusion_preselect_pass",
        JSON.stringify({
          tier: targetTier,
          hours: targetHours,
          roomId: roomData?.id,
        }),
      );
    } catch {}
    if (onOpenFusionPass) {
      onOpenFusionPass(targetTier, targetHours);
      return;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("open-fusion-pass", {
          detail: { step: "plans", tier: targetTier, hours: targetHours },
        }),
      );
    }
  };

  const shiftPrice = selectedShift
    ? Number(pricingData[selectedShift] || 0)
    : 0;
  const totalShiftCost = shiftPrice * selectedDays.length;

  const handleAction = async () => {
    if (activeTab === "hora" && selectedSlots.length === 0) {
      scrollToBookingSection();
      return;
    }
    if (
      activeTab === "turno" &&
      (!selectedShift || selectedDays.length === 0)
    ) {
      scrollToBookingSection();
      return toast({
        title: "Selecione o turno e os dias",
        description: "Escolha o turno e os dias da semana desejados abaixo.",
      });
    }

    setActionLoading(true);
    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();
      if (authError || !user) {
        toast({
          title: "Acesso restrito",
          description: "Você precisa entrar na sua conta para continuar.",
        });
        router.push("/login");
        return;
      }

      const { data: profile } = await supabase
        .from("profiles")
        .select("full_name, cpf, birth_date, address_street, address_number")
        .eq("id", user.id)
        .maybeSingle();

      const isProfileComplete = Boolean(
        profile?.full_name &&
        profile?.cpf &&
        profile?.birth_date &&
        profile?.address_street &&
        profile?.address_number,
      );
      if (!isProfileComplete) {
        setShowProfileModal(true);
        setActionLoading(false);
        return;
      }

      if (activeTab === "hora") {
        if (!selectedDate || isNaN(selectedDate.getTime())) {
          throw new Error("A data base selecionada é inválida.");
        }

        await fetchRoomBookings();
        const sortedSlots = [...selectedSlots].sort();
        for (const slotKey of sortedSlots) {
          if (isSlotBooked(slotKey)) {
            setSelectedSlots([]);
            throw new Error(
              "Um dos horários selecionados faz parte de um contrato fixo ou acabou de ser reservado. Escolha outro horário.",
            );
          }

          const [slotDateStr, slotTimeStr] = slotKey.split("|");
          const slotStartTime = parseSlotDateHelper(
            slotDateStr,
            slotTimeStr.split(" - ")[0],
          );
          const holidayCheck = isBookingSlotBlockedByHoliday(
            roomData.availability,
            slotStartTime.toISOString(),
          );
          if (holidayCheck.blocked) {
            setSelectedSlots([]);
            throw new Error(
              `Consultório fechado no feriado nacional (${holidayCheck.holidayName}). Escolha outra data.`,
            );
          }
        }

        const bookingPayloads = sortedSlots.map((slotKey: string) => {
          const [dateStr, slotTime] = slotKey.split("|");
          const startSlotStr = slotTime.split(" - ")[0];
          const endSlotStr = slotTime.split(" - ")[1];
          const startTime = parseSlotDateHelper(dateStr, startSlotStr);
          const endTime = parseSlotDateHelper(dateStr, endSlotStr);
          const slotPricing = getSlotPricingDetails(slotKey);
          return {
            user_id: user.id,
            room_id: roomData.id,
            start_time: startTime.toISOString(),
            end_time: endTime.toISOString(),
            total_cost: slotPricing.finalPrice,
            agreed_value_brl: slotPricing.finalPrice,
            status: "pending_payment",
            ...(slotPricing.campaign?.coupon?.id
              ? { booking_origin: `campaign_${slotPricing.campaign.coupon.id}` }
              : {}),
          };
        });

        bookingConfirmedRef.current = false;
        const { data: lockedData, error: lockError } = await supabase
          .from("bookings")
          .insert(bookingPayloads)
          .select("id");

        if (lockError || !lockedData) {
          await fetchRoomBookings();
          setSelectedSlots([]);
          throw new Error(
            "Este horário acabou de ser reservado por outro profissional. Escolha outro horário.",
          );
        }

        const createdLockIds = lockedData.map((d: any) => d.id);
        await fetchRoomBookings();

        const firstSlot = sortedSlots[0];
        const [startDateStr, startTimeStr] = firstSlot.split("|");
        const startSlotStr = startTimeStr.split(" - ")[0];
        const startDate = parseSlotDateHelper(startDateStr, startSlotStr);
        const totalHours = selectedSlots.length;
        const endDateForApi = new Date(
          startDate.getTime() + totalHours * 60 * 60 * 1000,
        );

        const response = await fetch("/api/bookings/calculate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomId: roomData.id,
            startTime: startDate.toISOString(),
            endTime: endDateForApi.toISOString(),
            slots: bookingPayloads.map((b) => ({
              startTime: b.start_time,
              endTime: b.end_time,
            })),
            lockIds: createdLockIds,
          }),
        });

        const contentType = response.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          await supabase.from("bookings").delete().in("id", createdLockIds);
          await fetchRoomBookings();
          throw new Error("Erro de rota: A API de cálculo não foi encontrada.");
        }

        const summaryData = await response.json();
        if (!response.ok) {
          await supabase.from("bookings").delete().in("id", createdLockIds);
          await fetchRoomBookings();
          throw new Error(summaryData.error || "Erro ao calcular valores.");
        }

        const { data: txs } = await supabase
          .from("wallet_transactions")
          .select("amount, tier, description, created_at, expires_at")
          .eq("user_id", user.id)
          .order("created_at", { ascending: true });

        const fifoBalances = computeWalletBalancesFIFO(txs || []);
        const required = Number(
          summaryData.creditsRequired || selectedSlots.length,
        );
        const tierSelection = selectCreditTierForBooking(
          roomData.tier,
          required,
          fifoBalances,
        );

        setCheckoutSummary({
          ...summaryData,
          usedTier: tierSelection.usedTier,
          currentBalance: tierSelection.availableInChosenTier,
          hasEnoughCredits: tierSelection.hasEnoughCredits,
          upgradeFeeBRL: tierSelection.hasEnoughCredits
            ? 0
            : summaryData.upgradeFeeBRL,
          lockIds: createdLockIds,
        });
        setIsCheckoutOpen(true);
      } else {
        toast({
          title: "Iniciando negociação...",
          description: "Criando canal seguro com a clínica e a Fusion...",
        });
        const { data: existingChat } = await supabase
          .from("chats")
          .select("id")
          .eq("room_id", roomData.id)
          .eq("guest_id", user.id)
          .eq("type", "negotiation")
          .maybeSingle();

        if (!existingChat) {
          const { error: insertError } = await supabase.from("chats").insert({
            type: "negotiation",
            status: "open",
            room_id: roomData.id,
            guest_id: user.id,
            host_id: roomData.host_id,
          });
          if (insertError) throw insertError;
        }
        toast({
          title: "Canal aberto!",
          description: "Redirecionando para as mensagens...",
        });
        if (onNavigateToChat) {
          onNavigateToChat();
        } else {
          onBack();
        }
      }
    } catch (err: any) {
      console.error("Erro no handleAction:", err);
      toast({
        variant: "destructive",
        title: "Erro na operação",
        description: err.message,
      });
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmCheckout = async (
    method: "wallet" | "pix" | "card",
    appliedCoupon?: any,
    cardData?: CardData,
  ) => {
    if (!checkoutSummary) return;
    setActionLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Usuário não autenticado.");

      const lockIds: string[] = (checkoutSummary as any).lockIds || [];
      let finalCreditsRequired = checkoutSummary.creditsRequired;
      let finalHourlyCost = totalHourlyCost;

      if (appliedCoupon && totalCampaignDiscountBRL === 0) {
        if (appliedCoupon.type === "percentage") {
          finalCreditsRequired -=
            finalCreditsRequired * (appliedCoupon.discount_value / 100);
          finalHourlyCost -=
            finalHourlyCost * (appliedCoupon.discount_value / 100);
        } else if (appliedCoupon.type === "fixed") {
          finalCreditsRequired -= appliedCoupon.discount_value;
          finalHourlyCost -=
            (appliedCoupon.discount_value / checkoutSummary.creditsRequired) *
            finalHourlyCost;
        } else if (appliedCoupon.type === "bogo") {
          finalCreditsRequired -= 1;
          finalHourlyCost -= finalHourlyCost / checkoutSummary.creditsRequired;
        }
        finalCreditsRequired = Math.max(0, finalCreditsRequired);
        finalHourlyCost = Math.max(0, finalHourlyCost);
      }

      if (method === "wallet") {
        const creditCostPerHour = finalCreditsRequired / selectedSlots.length;
        const usedTier = normalizeCreditTier(
          checkoutSummary.usedTier || roomData.tier || "start",
        );

        const [userTxsRes, allPkgsRes, userSubsRes] = await Promise.all([
          supabase
            .from("wallet_transactions")
            .select("amount, tier, description, created_at, expires_at")
            .eq("user_id", user.id)
            .order("created_at", { ascending: true }),
          supabase.from("packages").select("id, tier, hours, price, active"),
          supabase
            .from("subscriptions")
            .select("id, tier, hours, status")
            .eq("user_id", user.id),
        ]);

        const { hourlyRateBrl } = resolveCreditHourlyValueBRL({
          usedTier,
          userTransactions: userTxsRes.data || [],
          userSubscriptions: userSubsRes.data || [],
          packages: allPkgsRes.data || [],
        });

        const unitBookingValueBrl = Number(
          (hourlyRateBrl * creditCostPerHour).toFixed(2),
        );

        const { error: updateError } = await supabase
          .from("bookings")
          .update({
            total_cost: creditCostPerHour,
            status: "confirmed",
            booking_origin: `wallet_${usedTier}`,
            agreed_value_brl: unitBookingValueBrl,
          })
          .in("id", lockIds);

        if (updateError) {
          throw new Error(
            "Este horário acabou de ser reservado por outro profissional.",
          );
        }

        bookingConfirmedRef.current = true;
        const { error: walletError } = await supabase
          .from("wallet_transactions")
          .insert({
            user_id: user.id,
            amount: -finalCreditsRequired,
            type: "usage",
            tier: usedTier,
            description: `Reserva em Créditos (${usedTier.toUpperCase()} - R$ ${hourlyRateBrl.toFixed(2)}/h): ${roomData.name}`,
          });
        if (walletError) throw walletError;

        if (lockIds && lockIds[0]) {
          sendBookingNotificationEmails(lockIds[0]).catch((e) =>
            console.error("Erro ao enviar e-mail de reserva:", e),
          );
        }

        await fetchRoomBookings();
        toast({
          title: "Reserva Confirmada!",
          description: "A sala foi agendada e os créditos consumidos.",
        });
        setIsCheckoutOpen(false);
        setCheckoutSummary(null);
        setSelectedSlots([]);
        onBack();
      } else {
        toast({
          title: "Processando pagamento...",
          description: "Por favor, aguarde um instante.",
        });

        const paymentRef = lockIds[0];
        const { error: updateError } = await supabase
          .from("bookings")
          .update({
            status: "pending_payment",
          })
          .in("id", lockIds);
        if (updateError) throw updateError;

        let formattedCard = undefined;
        let holderInfo = undefined;
        if (method === "card" && cardData) {
          const [expMonth, expYear] = cardData.expiry.split("/");
          const yearFormatted =
            expYear?.length === 2 ? `20${expYear}` : expYear;
          formattedCard = {
            holderName: cardData.name.toUpperCase(),
            number: cardData.number.replace(/\D/g, ""),
            expiryMonth: expMonth?.trim(),
            expiryYear: yearFormatted?.trim(),
            ccv: cardData.cvv,
          };
          const { data: userProfile } = await supabase
            .from("profiles")
            .select("*")
            .eq("id", user.id)
            .single();
          holderInfo = {
            name: cardData.name.toUpperCase(),
            email: user.email || "medico@fusionclinic.com.br",
            cpfCnpj: cardData.cpf.replace(/\D/g, ""),
            postalCode: userProfile?.cep?.replace(/\D/g, "") || "01310100",
            addressNumber: userProfile?.address_number || "1000",
            phone: userProfile?.phone?.replace(/\D/g, "") || "11999999999",
          };
        }

        const response = await fetch("/api/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            checkoutType: "booking",
            price: finalHourlyCost,
            paymentRef: paymentRef,
            bookingIds: lockIds,
            billingType: method === "card" ? "CREDIT_CARD" : "PIX",
            creditCard: formattedCard,
            creditCardHolderInfo: holderInfo,
            cardData: cardData,
            couponId: appliedCoupon?.id || undefined,
          }),
        });

        const data = await response.json();
        if (!response.ok) throw new Error(data.error);

        await fetchRoomBookings();

        if (method === "pix" && data.pixQrCode) {
          setPixQrCode(data.pixQrCode);
          setPixCopyPaste(data.pixCopyPaste);
          setActiveBookingId(lockIds[0]);
          setActionLoading(false);
          return;
        }

        bookingConfirmedRef.current = true;
        if (lockIds && lockIds[0]) {
          await Promise.allSettled([
            sendBookingNotificationEmails(lockIds[0]),
            sendPaymentNotificationEmails({
              userId: user.id,
              amountBrl: finalHourlyCost,
              paymentMethod: "Cartão de Crédito",
              description: `Reserva Avulsa: ${roomData.name}`,
              hostId: roomData.host_id,
            }),
          ]);
        }

        await fetchRoomBookings();
        toast({
          title: "Pagamento Aprovado!",
          description: "Sua reserva foi confirmada com sucesso.",
        });
        setIsCheckoutOpen(false);
        setCheckoutSummary(null);
        setSelectedSlots([]);
        window.location.reload();
      }
    } catch (err: any) {
      console.error(err);
      toast({
        variant: "destructive",
        title: "Erro na confirmação",
        description: err.message,
      });
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const handleFavoriteToggle = async () => {
    if (isFavoriteLoading || !roomData) return;
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      toast({
        title: "Acesso restrito",
        description: "Você precisa fazer login para favoritar.",
      });
      router.push("/login");
      return;
    }
    setIsFavoriteLoading(true);
    try {
      if (isFavorited) {
        const { error } = await supabase
          .from("favorites")
          .delete()
          .eq("user_id", user.id)
          .eq("room_id", roomData.id);
        if (error) throw error;
        setIsFavorited(false);
        toast({ description: "Sala removida dos favoritos." });
      } else {
        const { error } = await supabase
          .from("favorites")
          .insert({ user_id: user.id, room_id: roomData.id });
        if (error) throw error;
        setIsFavorited(true);
        toast({
          title: "Salvo!",
          description: "A sala foi adicionada aos favoritos.",
        });
      }
    } catch {
      toast({
        variant: "destructive",
        title: "Erro",
        description: "Não foi possível salvar o favorito.",
      });
    } finally {
      setIsFavoriteLoading(false);
    }
  };

  const handleShare = async () => {
    if (isSharing) return;
    setIsSharing(true);
    const shareData = {
      title: roomData?.name || "Sala na Fusion Clinic",
      text: `Confira este espaço na Fusion Clinic: ${roomData?.name || "Consultório"}`,
      url: window.location.href,
    };
    try {
      if (navigator.share) await navigator.share(shareData);
      else {
        await navigator.clipboard.writeText(shareData.url);
        toast({ title: "Link copiado!" });
      }
    } catch (err: any) {
      if (err.name !== "AbortError") {
        await navigator.clipboard.writeText(shareData.url);
        toast({ title: "Link copiado!" });
      }
    } finally {
      setTimeout(() => setIsSharing(false), 500);
    }
  };

  const openLightbox = (index: number) => {
    setCurrentPhotoIndex(index);
    setIsLightboxOpen(true);
    setTimeout(() => {
      if (lightboxRef.current)
        lightboxRef.current.scrollLeft =
          lightboxRef.current.clientWidth * index;
    }, 10);
  };

  const handleLightboxScroll = () => {
    if (lightboxRef.current) {
      const scrollPosition = lightboxRef.current.scrollLeft;
      const width = lightboxRef.current.clientWidth;
      const newIndex = Math.round(scrollPosition / width);
      if (newIndex !== currentPhotoIndex) setCurrentPhotoIndex(newIndex);
    }
  };

  const nextPhoto = () => {
    if (
      currentPhotoIndex < (roomData?.address_details?.gallery?.length || 0) &&
      lightboxRef.current
    ) {
      lightboxRef.current.scrollBy({
        left: lightboxRef.current.clientWidth,
        behavior: "smooth",
      });
    }
  };

  const prevPhoto = () => {
    if (currentPhotoIndex > 0 && lightboxRef.current) {
      lightboxRef.current.scrollBy({
        left: -lightboxRef.current.clientWidth,
        behavior: "smooth",
      });
    }
  };

  const toggleSlot = (slotKey: string) => {
    setSelectedSlots((prev: string[]) =>
      prev.includes(slotKey)
        ? prev.filter((s: string) => s !== slotKey)
        : [...prev, slotKey].sort(),
    );
  };

  const toggleDay = (day: number) => {
    setSelectedDays((prev: number[]) =>
      prev.includes(day)
        ? prev.filter((d: number) => d !== day)
        : [...prev, day].sort(),
    );
  };

  const nextMonth = () => setCurrentMonthView(addMonths(currentMonthView, 1));
  const prevMonth = () => setCurrentMonthView(addMonths(currentMonthView, -1));

  const monthStart = startOfMonth(currentMonthView);
  const monthEnd = endOfMonth(monthStart);
  const calendarDays = eachDayOfInterval({
    start: startOfWeek(monthStart),
    end: endOfWeek(monthEnd),
  });
  const canGoPrevMonth = !isBefore(
    startOfMonth(currentMonthView),
    startOfMonth(today),
  );

  const rawGallery = Array.isArray(address.gallery) ? address.gallery : [];
  const allImages: string[] = [roomData.image_url, ...rawGallery].filter(
    Boolean,
  );
  const imagesToShow: string[] = allImages.slice(0, 5);
  const totalImages = imagesToShow.length;

  const isPartner = roomData.is_partner === true;
  const roomModalities: string[] = Array.isArray(roomData.modalities)
    ? roomData.modalities
    : [];
  const displayAmenities: string[] =
    Array.isArray(address.amenities) && address.amenities.length > 0
      ? address.amenities
      : ["wifi", "tv", "coffee", "ac", "printer", "parking"];

  const getGridClass = (total: number, index: number) => {
    if (total === 1) return "col-span-4 row-span-2";
    if (total === 2) return "col-span-2 row-span-2";
    if (total === 3)
      return index === 0 ? "col-span-2 row-span-2" : "col-span-2 row-span-1";
    if (total === 4)
      return index === 0
        ? "col-span-2 row-span-2"
        : index === 1
          ? "col-span-2 row-span-1"
          : "col-span-1 row-span-1";
    return index === 0 ? "col-span-2 row-span-2" : "col-span-1 row-span-1";
  };

  const mapSearchQuery = encodeURIComponent(
    `${address.neighborhood || ""}, ${address.city || ""}`,
  );
  const clinicHostName = roomData.profiles?.full_name || "Equipe Fusion Clinic";
  const avgRating =
    reviews.length > 0
      ? (
          reviews.reduce(
            (acc: number, curr: any) => acc + Number(curr.rating || 0),
            0,
          ) / reviews.length
        ).toFixed(1)
      : "Novo";

  const filteredReviews =
    reviewFilter === 0
      ? reviews
      : reviews.filter((r: any) => r.rating === reviewFilter);

  const baseAvulsoPrice = getBasePrice();
  const activeSelectedPkg =
    packages.find((p: any) => Number(p.hours) === Number(selectedPkgHours)) ||
    packages[1] ||
    packages[0] ||
    null;

  const bestHourlyRateInPass =
    packages.length > 0
      ? Math.min(
          ...packages.map((p: any) => {
            const h = Math.max(1, Number(p.hours) || 1);
            const pr = Number(p.price) || 0;
            const total = h > 1 && pr <= 120 ? pr * h : pr;
            return total / h;
          }),
        )
      : baseAvulsoPrice * 0.7;

  const maxDiscountPct = Math.max(
    15,
    Math.min(
      41,
      Math.round(
        ((baseAvulsoPrice - bestHourlyRateInPass) / baseAvulsoPrice) * 100,
      ),
    ),
  );

  const roomTierLabel =
    normalizeCreditTier(roomData.tier) === "master"
      ? "Premium"
      : normalizeCreditTier(roomData.tier) === "vip"
        ? "VIP"
        : "Basic";

  const selectedDayCampaign = isSelectedDateClosedHoliday
    ? null
    : getCampaignForDateAndHour(selectedDate);

  return (
    <div className="fixed inset-0 z-[100] bg-white flex flex-col animate-in slide-in-from-bottom-4 duration-300">
      <CampaignRulesModal
        isOpen={Boolean(rulesModalData)}
        onClose={() => setRulesModalData(null)}
        campaignName={rulesModalData?.name}
        rulesText={rulesModalData?.rulesText}
        badgeText={rulesModalData?.badgeText}
      />

      <div className="flex-none bg-white z-30 border-b border-slate-100 md:border-transparent">
        <div className="max-w-5xl mx-auto pt-5 px-5 flex justify-between items-center pb-3.5">
          <button
            onClick={onBack}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white border border-slate-200 text-slate-900 transition-colors hover:bg-slate-50 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2.5">
            <button
              onClick={handleShare}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white border border-slate-200 transition-colors hover:bg-slate-50 cursor-pointer"
            >
              <Share className="w-4 h-4 text-slate-900" />
            </button>
            <button
              onClick={handleFavoriteToggle}
              disabled={isFavoriteLoading}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white border border-slate-200 transition-colors hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <Heart
                className={`w-5 h-5 transition-colors ${
                  isFavorited ? "fill-red-500 text-red-500" : "text-slate-900"
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto pb-28 md:pb-12 scrollbar-hide">
        <div className="max-w-5xl mx-auto px-5 pt-2 pb-5">
          {isPartner && (
            <div className="mb-2.5 inline-flex items-center gap-1.5 bg-stone-100 text-stone-800 border border-stone-200/80 text-[11px] font-bold px-2.5 py-1 rounded-md">
              <BadgeCheck className="w-3.5 h-3.5 text-[#BF4B24]" />
              Espaço Verificado • Fusion Partner
            </div>
          )}
          <div className="flex justify-between items-start gap-4 mb-2">
            <h1 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight leading-tight">
              {roomData.name || "Consultório"}
            </h1>
            <div className="flex items-center gap-1 bg-stone-100 px-2.5 py-1 rounded-lg shrink-0 mt-0.5">
              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
              <span className="text-xs font-bold text-slate-800">
                {avgRating}{" "}
                <span className="text-slate-500 font-medium hidden md:inline">
                  ({reviews.length})
                </span>
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs md:text-sm text-slate-600">
            <div className="flex items-center gap-1 font-semibold text-slate-700">
              <MapPin className="w-3.5 h-3.5 text-[#BF4B24]" />
              {address.neighborhood
                ? `${address.neighborhood}, ${address.city || ""}`
                : address.city
                  ? `${address.city}, ${address.state}`
                  : "Localização verificada"}
            </div>
            <span className="text-slate-300">•</span>
            <div className="flex items-center gap-1 text-slate-600">
              <Users className="w-3.5 h-3.5 text-slate-400" />
              Até {address.capacity || 4} pessoas
            </div>
          </div>
        </div>

        <div className="md:hidden relative w-full h-[34vh] bg-slate-100 flex overflow-x-auto snap-x snap-mandatory scrollbar-hide touch-pan-x">
          {allImages.length > 0 ? (
            allImages.map((img: string, idx: number) => (
              <div
                key={idx}
                onClick={() => setIsAllPhotosOpen(true)}
                className="relative w-full h-full shrink-0 snap-center snap-always cursor-pointer"
              >
                <Image
                  src={img}
                  alt={`Foto ${idx + 1}`}
                  fill
                  quality={75}
                  className="object-cover"
                  sizes="100vw"
                  priority={idx < 3}
                />
              </div>
            ))
          ) : (
            <div className="w-full h-full flex items-center justify-center text-slate-400 font-medium bg-slate-100">
              Sem fotos
            </div>
          )}
          {allImages.length > 0 && (
            <button
              onClick={() => setIsAllPhotosOpen(true)}
              className="absolute bottom-3.5 right-4 bg-slate-900/80 backdrop-blur-xs text-white font-semibold text-xs py-1.5 px-3 rounded-lg flex items-center gap-1.5"
            >
              <Grid className="w-3.5 h-3.5" /> 1/{allImages.length}
            </button>
          )}
        </div>

        <div className="md:hidden px-5 pt-4">
          <div className="bg-stone-50 border border-stone-200/90 rounded-2xl p-3.5 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-white border border-stone-200 flex items-center justify-center shrink-0">
                  <CalendarIcon className="w-4 h-4 text-[#BF4B24]" />
                </div>
                <div>
                  <p className="text-xs font-bold text-slate-900">
                    {isSameDay(selectedDate, today)
                      ? "Disponibilidade para Hoje"
                      : format(selectedDate, "dd 'de' MMMM", { locale: ptBR })}
                  </p>
                  <p className="text-[11px] text-slate-500 font-medium">
                    {freeSlotsForSelectedDate.length > 0
                      ? `${freeSlotsForSelectedDate.length} horário(s) livre(s) nesta data`
                      : isSelectedDateClosedHoliday && selectedDateHolidayName
                        ? `Feriado Nacional (${selectedDateHolidayName}) — Fechado`
                        : "Toque para escolher outra data no calendário"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={scrollToBookingSection}
                className="text-xs font-bold text-[#BF4B24] bg-white border border-stone-200 px-3 py-2 rounded-xl shrink-0 active:scale-95 transition-transform"
              >
                Ver calendário
              </button>
            </div>

            {activeTab === "hora" && freeSlotsForSelectedDate.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide pt-1">
                {freeSlotsForSelectedDate
                  .slice(0, 5)
                  .map((slotTime: string) => {
                    const slotKey = `${format(selectedDate, "yyyy-MM-dd")}|${slotTime}`;
                    const isSelected = selectedSlots.includes(slotKey);
                    const pricing = getSlotPricingDetails(slotKey);
                    return (
                      <button
                        key={slotKey}
                        type="button"
                        onClick={() => toggleSlot(slotKey)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap border transition-colors shrink-0 flex items-center gap-1 ${
                          isSelected
                            ? "bg-[#BF4B24] text-white border-[#BF4B24]"
                            : pricing.campaign
                              ? "bg-slate-900 text-white border-slate-900 shadow-sm"
                              : "bg-white text-slate-700 border-stone-200 hover:border-stone-300"
                        }`}
                      >
                        <span>{slotTime.split(" - ")[0]}</span>
                        {pricing.campaign && (
                          <span
                            className={`text-[9px] font-black px-1 rounded ${
                              isSelected
                                ? "bg-black/20 text-white"
                                : "bg-white text-slate-900"
                            }`}
                          >
                            {pricing.campaign.badgeText}
                          </span>
                        )}
                      </button>
                    );
                  })}
                {freeSlotsForSelectedDate.length > 5 && (
                  <button
                    type="button"
                    onClick={scrollToBookingSection}
                    className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 bg-stone-200/60 whitespace-nowrap shrink-0"
                  >
                    +{freeSlotsForSelectedDate.length - 5} horários
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="hidden md:block max-w-5xl mx-auto px-5 mb-8">
          <div className="grid grid-cols-4 grid-rows-2 gap-2 h-[420px] w-full rounded-2xl overflow-hidden relative bg-slate-100">
            {imagesToShow.map((img: string, idx: number) => {
              const gridClass = getGridClass(totalImages, idx);
              return (
                <div
                  key={idx}
                  onClick={() => setIsAllPhotosOpen(true)}
                  className={`relative group ${gridClass}`}
                >
                  <Image
                    src={img}
                    alt={`Detalhe ${idx + 1}`}
                    fill
                    className="object-cover transition-all duration-300 group-hover:scale-[1.01] group-hover:brightness-95 cursor-pointer"
                    sizes="(max-width: 768px) 100vw, 50vw"
                    priority={idx === 0}
                  />
                </div>
              );
            })}
            {allImages.length > 5 && (
              <button
                onClick={() => setIsAllPhotosOpen(true)}
                className="absolute bottom-4 right-4 bg-white hover:bg-slate-50 border border-slate-200 text-slate-900 font-semibold text-xs py-2 px-4 rounded-xl flex items-center gap-2 shadow-sm transition-transform active:scale-95"
              >
                <Grid className="w-3.5 h-3.5" /> Mostrar todas as{" "}
                {allImages.length} fotos
              </button>
            )}
          </div>
        </div>

        <div className="px-5 py-6 max-w-5xl mx-auto flex flex-col lg:grid lg:grid-cols-12 gap-10">
          <div className="order-1 lg:order-1 lg:col-span-7 space-y-7">
            <div className="flex items-center justify-between pb-5 border-b border-slate-100">
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-full bg-stone-100 border border-stone-200 flex items-center justify-center text-slate-700 shrink-0">
                  <Building2 className="w-5 h-5 text-[#BF4B24]" />
                </div>
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    Espaço gerenciado por {clinicHostName}
                  </p>
                  <p className="text-xs text-slate-500 font-medium mt-0.5">
                    Check-in digital na porta • Hora clínica de 50 min
                  </p>
                </div>
              </div>
            </div>

            {packages.length > 0 && activeTab === "hora" && (
              <div
                ref={fusionPassCardRef}
                className="rounded-2xl border border-[#BF4B24]/30 bg-[#FAF7F5] overflow-hidden transition-all duration-300 shadow-2xs"
              >
                <div
                  onClick={() => setIsPassDetailsExpanded((prev) => !prev)}
                  className="p-4 sm:p-5 cursor-pointer flex items-center justify-between gap-4 hover:bg-orange-50/40 transition-colors"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#BF4B24] text-white">
                        <Tag className="w-3 h-3" />
                        Fusion Pass+
                      </span>
                      <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 rounded-full">
                        Economize até {maxDiscountPct}% nesta sala
                      </span>
                    </div>
                    <h3 className="text-sm sm:text-base font-bold text-stone-900 pt-0.5">
                      Atenda aqui por{" "}
                      <span className="text-[#BF4B24] font-black">
                        R$ {bestHourlyRateInPass.toFixed(2).replace(".", ",")}
                        /hora
                      </span>{" "}
                      <span className="text-xs font-normal text-stone-500">
                        (em vez de R${" "}
                        {baseAvulsoPrice.toFixed(2).replace(".", ",")}/h no
                        avulso)
                      </span>
                    </h3>
                    <p className="text-xs text-stone-500">
                      Toque para simular seu pacote de horas e ver como funciona
                      o desconto
                    </p>
                  </div>
                  <button
                    type="button"
                    className="px-3.5 py-2 rounded-xl bg-white border border-stone-200/90 text-xs font-bold text-[#BF4B24] shrink-0 flex items-center gap-1 shadow-2xs"
                  >
                    <span className="hidden sm:inline">
                      {isPassDetailsExpanded ? "Ocultar" : "Ver desconto"}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform duration-200 ${
                        isPassDetailsExpanded ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                </div>

                {isPassDetailsExpanded && activeSelectedPkg && (
                  <div className="px-4 pb-5 sm:px-5 sm:pb-5 pt-2 border-t border-[#BF4B24]/15 bg-white space-y-4 animate-in fade-in duration-200">
                    <div>
                      <p className="text-xs font-bold text-stone-700 mb-2">
                        1. Escolha quantas horas por mês você costuma atender
                        (Salas {roomTierLabel}):
                      </p>
                      <div className="grid grid-cols-3 gap-2">
                        {packages.map((pkg: any) => {
                          const isSelected =
                            Number(selectedPkgHours) === Number(pkg.hours);
                          const h = Math.max(1, Number(pkg.hours) || 1);
                          const pr = Number(pkg.price) || 0;
                          const total = h > 1 && pr <= 120 ? pr * h : pr;
                          const hrRate = total / h;
                          return (
                            <button
                              key={pkg.id || pkg.hours}
                              type="button"
                              onClick={() => setSelectedPkgHours(pkg.hours)}
                              className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                                isSelected
                                  ? "border-[#BF4B24] bg-[#FAF7F5] ring-1 ring-[#BF4B24]"
                                  : "border-stone-200 bg-white hover:border-stone-300"
                              }`}
                            >
                              <span className="text-xs sm:text-sm font-bold text-stone-900 block">
                                {h} horas
                              </span>
                              <span className="text-[11px] font-semibold text-[#BF4B24] block mt-0.5">
                                R$ {hrRate.toFixed(2).replace(".", ",")}/h
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {(() => {
                      const pkgHours = Math.max(
                        1,
                        Number(activeSelectedPkg.hours || 1),
                      );
                      const rawPr = Number(activeSelectedPkg.price || 0);
                      const pkgTotalBRL =
                        pkgHours > 1 && rawPr <= 120 ? rawPr * pkgHours : rawPr;
                      const hourlyRate = pkgTotalBRL / pkgHours;
                      const avulsoTotalBRL = baseAvulsoPrice * pkgHours;
                      const savingsBRL = Math.max(
                        0,
                        avulsoTotalBRL - pkgTotalBRL,
                      );
                      return (
                        <div className="p-3.5 rounded-xl bg-stone-50 border border-stone-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <span className="text-[11px] font-semibold text-stone-500">
                              Pacote de {pkgHours} horas (Salas {roomTierLabel})
                            </span>
                            <div className="flex items-baseline gap-2">
                              <span className="text-xl font-black text-stone-900">
                                R$ {hourlyRate.toFixed(2).replace(".", ",")}/h
                              </span>
                              <span className="text-xs text-stone-400 line-through">
                                R${" "}
                                {baseAvulsoPrice.toFixed(2).replace(".", ",")}/h
                              </span>
                            </div>
                            <p className="text-[11px] text-stone-500">
                              Total do pacote: R${" "}
                              {pkgTotalBRL.toLocaleString("pt-BR", {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </p>
                          </div>
                          {savingsBRL > 0 && (
                            <div className="bg-emerald-50 border border-emerald-200/70 px-3 py-2 rounded-xl text-left sm:text-right shrink-0">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 block">
                                Sua economia imediata
                              </span>
                              <span className="text-sm font-black text-emerald-700 flex items-center sm:justify-end gap-1 mt-0.5">
                                <TrendingDown className="w-4 h-4" />
                                R${" "}
                                {savingsBRL.toLocaleString("pt-BR", {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}{" "}
                                no mês
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 text-[11px] text-stone-600">
                      <div className="flex items-start gap-2 p-2.5 rounded-xl bg-[#FAF7F5]/60 border border-stone-200/60">
                        <Unlock className="w-3.5 h-3.5 text-[#BF4B24] shrink-0 mt-0.5" />
                        <span>
                          <strong className="text-stone-900 block">
                            Cancele quando quiser
                          </strong>
                          Sem fidelidade e sem multa.
                        </span>
                      </div>
                      <div className="flex items-start gap-2 p-2.5 rounded-xl bg-[#FAF7F5]/60 border border-stone-200/60">
                        <CalendarClock className="w-3.5 h-3.5 text-[#BF4B24] shrink-0 mt-0.5" />
                        <span>
                          <strong className="text-stone-900 block">
                            30 dias para utilizar
                          </strong>
                          Créditos liberados na hora na carteira.
                        </span>
                      </div>
                      <div className="flex items-start gap-2 p-2.5 rounded-xl bg-[#FAF7F5]/60 border border-stone-200/60">
                        <ArrowLeftRight className="w-3.5 h-3.5 text-[#BF4B24] shrink-0 mt-0.5" />
                        <span>
                          <strong className="text-stone-900 block">
                            Doe ou negocie horas
                          </strong>
                          Não usou tudo? Repasse a outros profissionais.
                        </span>
                      </div>
                    </div>

                    <Button
                      type="button"
                      onClick={handleGoToFusionPass}
                      className="w-full h-11 bg-[#BF4B24] hover:bg-[#9A3C1D] text-white font-bold text-xs sm:text-sm rounded-xl shadow-xs flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <span>
                        Assinar pacote de {activeSelectedPkg.hours}h com
                        desconto
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </Button>
                  </div>
                )}
              </div>
            )}

            <section>
              <h2 className="text-lg font-bold text-slate-900 mb-2.5">
                Sobre o consultório
              </h2>
              <p className="text-slate-600 leading-relaxed text-sm">
                {roomData.description ||
                  "Consultório preparado para atendimentos de saúde, com isolamento acústico, climatização e recepção equipada para receber seus pacientes com conforto."}
              </p>
            </section>

            <div className="w-full h-px bg-slate-100" />

            <section>
              <h2 className="text-lg font-bold text-slate-900 mb-4">
                O que este espaço oferece
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {displayAmenities.map((amId: string) => {
                  const amenityDef = AMENITIES_LIST.find((a) => a.id === amId);
                  if (!amenityDef) return null;
                  const Icon = amenityDef.icon;
                  return (
                    <div
                      key={amId}
                      className="flex items-center gap-3 p-3.5 rounded-xl bg-stone-50/70 border border-stone-200/70"
                    >
                      <Icon className="w-5 h-5 text-slate-700 shrink-0" />
                      <span className="text-xs font-semibold text-slate-800">
                        {amenityDef.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="w-full h-px bg-slate-100" />

            <section>
              <h2 className="text-lg font-bold text-slate-900 mb-4">
                Localização aproximada
              </h2>
              <div className="relative w-full h-60 bg-slate-100 rounded-2xl overflow-hidden border border-slate-200">
                <div className="absolute top-[-70px] left-0 w-full h-[calc(100%+70px)] pointer-events-none">
                  <iframe
                    width="100%"
                    height="100%"
                    style={{ border: 0 }}
                    loading="lazy"
                    allowFullScreen
                    src={`https://www.google.com/maps?q=${mapSearchQuery}&output=embed&z=15`}
                  ></iframe>
                </div>
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-40 h-40 bg-[#BF4B24]/15 border border-[#BF4B24]/40 rounded-full"></div>
                </div>
                <div className="absolute bottom-3.5 left-3.5 right-3.5 md:right-auto md:w-64 bg-white/95 backdrop-blur-xs px-4 py-2.5 rounded-xl shadow-xs border border-slate-200/80 flex items-center gap-3 pointer-events-none">
                  <div className="w-8 h-8 rounded-lg bg-stone-100 flex items-center justify-center shrink-0">
                    <MapPin className="w-4 h-4 text-[#BF4B24]" />
                  </div>
                  <div className="overflow-hidden">
                    <p className="text-xs font-bold text-slate-900 truncate">
                      {address.neighborhood || "Região Central"}
                    </p>
                    <p className="text-[11px] font-medium text-slate-500 truncate">
                      {address.city
                        ? `${address.city}, ${address.state}`
                        : "Localização verificada"}
                    </p>
                  </div>
                </div>
              </div>
              <div className="bg-stone-50 rounded-xl p-3.5 mt-3 border border-stone-200/70 flex items-start gap-3">
                <Lock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                <p className="text-xs text-slate-600 leading-relaxed">
                  Para privacidade da clínica, o número exato, sala e instruções
                  de acesso são liberados assim que sua reserva é confirmada.
                </p>
              </div>
            </section>
          </div>

          <div
            ref={bookingSectionRef}
            className="order-2 lg:order-2 lg:col-span-5 flex flex-col gap-6 scroll-mt-20"
          >
            <div
              className={`bg-white p-5 md:p-6 border rounded-2xl transition-all duration-300 md:shadow-md md:h-fit md:sticky md:top-24 flex flex-col ${
                highlightSchedule
                  ? "border-[#BF4B24] ring-4 ring-[#BF4B24]/15"
                  : "border-slate-200"
              }`}
            >
              {roomModalities.length > 1 && (
                <div className="flex bg-stone-100 p-1 rounded-xl mb-5">
                  {roomModalities.includes("hora") && (
                    <button
                      onClick={() => setActiveTab("hora")}
                      className={`flex-1 text-xs font-bold py-2 rounded-lg transition-all ${
                        activeTab === "hora"
                          ? "bg-white shadow-xs text-slate-900"
                          : "text-slate-500"
                      }`}
                    >
                      Por Hora
                    </button>
                  )}
                  {roomModalities.includes("turno") && (
                    <button
                      onClick={() => setActiveTab("turno")}
                      className={`flex-1 text-xs font-bold py-2 rounded-lg transition-all ${
                        activeTab === "turno"
                          ? "bg-white shadow-xs text-slate-900"
                          : "text-slate-500"
                      }`}
                    >
                      Por Turno
                    </button>
                  )}
                  {roomModalities.includes("fixo") && (
                    <button
                      onClick={() => setActiveTab("fixo")}
                      className={`flex-1 text-xs font-bold py-2 rounded-lg transition-all ${
                        activeTab === "fixo"
                          ? "bg-white shadow-xs text-slate-900"
                          : "text-slate-500"
                      }`}
                    >
                      Fixo Mensal
                    </button>
                  )}
                </div>
              )}

              {activeTab === "hora" && (
                <section className="animate-in fade-in">
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">
                        Escolha a data e os horários
                      </h2>
                      <p className="text-xs text-slate-500">
                        Selecione um ou mais horários para reservar
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="text-lg font-bold text-slate-900">
                        R$ {getBasePrice()}
                      </span>
                      <span className="text-xs text-slate-500 block">
                        /hora avulsa
                      </span>
                    </div>
                  </div>

                  {selectedDayCampaign ? (
                    <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-950 space-y-2 shadow-md">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Flame className="w-4 h-4 text-amber-400 fill-amber-400 shrink-0" />
                          <div className="min-w-0">
                            <span className="text-[11px] font-black text-white block uppercase tracking-wide truncate">
                              {selectedDayCampaign.campaignName}
                            </span>
                            <span className="text-[10px] font-medium text-slate-300 block">
                              {selectedDayCampaign.eligibleHoursForDay.length >
                              0
                                ? `Horários em oferta hoje: ${selectedDayCampaign.eligibleHoursForDay
                                    .map(
                                      (h) => `${String(h).padStart(2, "0")}h`,
                                    )
                                    .join(", ")}`
                                : "Horários selecionados com desconto especial!"}
                            </span>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-white text-slate-900 text-[10px] font-black shrink-0">
                          {selectedDayCampaign.badgeText} OFF
                        </span>
                      </div>

                      {selectedDayCampaign.rulesText && (
                        <div className="pt-1.5 border-t border-white/10 flex items-center justify-between">
                          <span className="text-[10px] text-slate-400">
                            Consulte prazo de uso e remarcação:
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setRulesModalData({
                                name: selectedDayCampaign.campaignName,
                                rulesText: selectedDayCampaign.rulesText!,
                                badgeText: `${selectedDayCampaign.badgeText} OFF`,
                              })
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-[#FBBF24] hover:text-amber-300 underline underline-offset-2 cursor-pointer shrink-0"
                          >
                            <FileText className="w-3 h-3" />
                            <span>Ler regras</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    roomCampaigns.length > 0 && (
                      <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-950 text-[11px] font-medium text-white flex items-center justify-between gap-2 shadow-sm">
                        <div className="flex items-center gap-2 min-w-0">
                          <Flame className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>
                            Toque nos{" "}
                            <strong className="text-amber-400">
                              dias em preto
                            </strong>{" "}
                            no calendário para ver horários com desconto!
                          </span>
                        </div>
                        {firstRoomCampaignWithRules && (
                          <button
                            type="button"
                            onClick={() =>
                              setRulesModalData(firstRoomCampaignWithRules)
                            }
                            className="inline-flex items-center gap-1 text-[10px] font-bold text-[#FBBF24] hover:text-amber-300 underline underline-offset-2 cursor-pointer shrink-0"
                          >
                            <FileText className="w-3 h-3" />
                            <span>Regras</span>
                          </button>
                        )}
                      </div>
                    )
                  )}

                  {preselectedSlotStr && selectedSlots.length > 0 && (
                    <div className="mb-3 px-3 py-2 rounded-xl bg-orange-50 border border-orange-200/80 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-[#BF4B24] flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-[#BF4B24] shrink-0" />
                        Horário das {normalizeSlotLabel(preselectedSlotStr)} já
                        selecionado para você
                      </span>
                    </div>
                  )}

                  {packages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExpandAndScrollToPass}
                      className="w-full mb-4 px-3 py-2 rounded-xl bg-[#FAF7F5] hover:bg-orange-50/70 border border-[#BF4B24]/25 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                    >
                      <span className="text-[11px] font-medium text-stone-700">
                        No <strong className="text-[#BF4B24]">Pass+</strong> sai
                        a{" "}
                        <strong className="text-stone-900">
                          R$ {bestHourlyRateInPass.toFixed(2).replace(".", ",")}
                          /h
                        </strong>{" "}
                        <span className="text-emerald-700 font-bold">
                          (-{maxDiscountPct}%)
                        </span>
                      </span>
                      <span className="text-[11px] font-bold text-[#BF4B24] flex items-center shrink-0">
                        Ver pacote
                        <ChevronRight className="w-3.5 h-3.5" />
                      </span>
                    </button>
                  )}

                  <div className="w-full bg-stone-50/60 rounded-xl border border-stone-200/80 p-3.5 mb-5">
                    <div className="flex items-center justify-between mb-3">
                      <button
                        onClick={prevMonth}
                        disabled={!canGoPrevMonth}
                        className={`p-1.5 rounded-lg transition-colors ${
                          canGoPrevMonth
                            ? "text-slate-600 hover:bg-stone-200/60"
                            : "text-slate-200 cursor-not-allowed"
                        }`}
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <div className="font-bold text-slate-900 capitalize text-sm">
                        {format(currentMonthView, "MMMM 'de' yyyy", {
                          locale: ptBR,
                        })}
                      </div>
                      <button
                        onClick={nextMonth}
                        className="p-1.5 rounded-lg text-slate-600 hover:bg-stone-200/60 transition-colors"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-7 text-center mb-1.5">
                      {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map(
                        (d: string) => (
                          <div
                            key={d}
                            className="text-[10px] font-semibold text-slate-400 uppercase"
                          >
                            {d}
                          </div>
                        ),
                      )}
                    </div>
                    <div className="grid grid-cols-7 gap-y-1.5 gap-x-1">
                      {calendarDays.map((day: Date) => {
                        const dateStr = format(day, "yyyy-MM-dd");
                        const isSelected = isSameDay(day, selectedDate);
                        const isPast =
                          isBefore(day, today) && !isSameDay(day, today);
                        const isCurrentMonth = isSameMonth(
                          day,
                          currentMonthView,
                        );
                        const hasSelection = selectedSlots.some(
                          (slotKey: string) => slotKey.startsWith(dateStr),
                        );
                        const dayHolidayName =
                          !isPast && isCurrentMonth
                            ? getBrazilNationalHolidayName(day)
                            : null;
                        const isClosedHoliday =
                          Boolean(dayHolidayName) &&
                          isRoomHolidayClosedOnDate(
                            roomData?.availability,
                            day,
                          );
                        const dayCampaign =
                          !isPast && isCurrentMonth && !isClosedHoliday
                            ? getCampaignForDateAndHour(day)
                            : null;
                        return (
                          <button
                            key={day.toISOString()}
                            title={
                              isClosedHoliday && dayHolidayName
                                ? `Feriado Nacional: ${dayHolidayName} (Fechado)`
                                : undefined
                            }
                            onClick={() => {
                              if (!isPast) setSelectedDate(day);
                            }}
                            disabled={isPast || !isCurrentMonth}
                            className={`relative h-10 w-full rounded-lg text-xs font-semibold flex flex-col items-center justify-center transition-colors ${
                              !isCurrentMonth ? "invisible" : ""
                            } ${
                              isPast ? "text-slate-300 cursor-not-allowed" : ""
                            } ${
                              isSelected
                                ? "bg-[#BF4B24] text-white font-bold shadow-md"
                                : isClosedHoliday
                                  ? "bg-stone-200/70 text-stone-400 line-through hover:bg-stone-200"
                                  : dayCampaign
                                    ? "bg-slate-900 text-white border border-slate-950 hover:bg-slate-800 shadow-sm"
                                    : ""
                            } ${
                              !isSelected &&
                              !isClosedHoliday &&
                              !dayCampaign &&
                              !isPast &&
                              isCurrentMonth
                                ? "text-slate-700 hover:bg-stone-200/60"
                                : ""
                            }`}
                          >
                            <span className="relative z-10 leading-none">
                              {format(day, "d")}
                            </span>
                            {isClosedHoliday && !isSelected && (
                              <span className="text-[7px] font-bold uppercase tracking-tight leading-none mt-0.5 text-stone-500 no-underline">
                                Feriado
                              </span>
                            )}
                            {dayCampaign && !hasSelection && (
                              <span
                                className={`text-[8px] font-black leading-none mt-0.5 ${
                                  isSelected
                                    ? "text-white/90"
                                    : "text-amber-400"
                                }`}
                              >
                                {dayCampaign.badgeText}
                              </span>
                            )}
                            {hasSelection && (
                              <span className="absolute bottom-1 w-1.5 h-1.5 rounded-full bg-white" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {roomCampaigns.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-stone-200/70 flex items-center justify-center gap-2 text-[10px] font-bold text-slate-800">
                        <span className="w-2 h-2 rounded-full bg-slate-900" />
                        Dias em preto possuem horários com desconto (Black
                        Friday)
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between mb-2.5">
                    <h3 className="text-xs font-bold text-slate-800">
                      Horários em{" "}
                      <span className="text-[#BF4B24]">
                        {format(selectedDate, "dd/MM (EEEE)", {
                          locale: ptBR,
                        })}
                      </span>
                    </h3>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {freeSlotsForSelectedDate.length} livre(s)
                    </span>
                  </div>

                  {availableSlots.length === 0 ? (
                    <div className="text-center py-6 px-4 bg-stone-50 rounded-xl border border-stone-200/70">
                      <Clock className="w-5 h-5 text-slate-400 mx-auto mb-1.5" />
                      <p className="text-slate-700 font-semibold text-xs">
                        {isSelectedDateClosedHoliday && selectedDateHolidayName
                          ? `Feriado Nacional — ${selectedDateHolidayName}`
                          : "Nenhum horário disponível nesta data."}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {isSelectedDateClosedHoliday
                          ? "O consultório está fechado automaticamente neste feriado. Escolha outra data no calendário."
                          : "Experimente selecionar outro dia no calendário acima."}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 max-h-[250px] overflow-y-auto pr-1 scrollbar-hide">
                      {availableSlots.map((slotTime: string) => {
                        const slotKey = `${format(selectedDate, "yyyy-MM-dd")}|${slotTime}`;
                        const isBooked = isSlotBooked(slotKey);
                        const isPastSlot = isSlotPast(slotKey);
                        const isUnavailable = isBooked || isPastSlot;
                        const isSelected = selectedSlots.includes(slotKey);
                        const pricing = getSlotPricingDetails(slotKey);
                        const hasPromo =
                          !isUnavailable && Boolean(pricing.campaign);
                        return (
                          <button
                            key={slotKey}
                            type="button"
                            onClick={() =>
                              !isUnavailable && toggleSlot(slotKey)
                            }
                            disabled={isUnavailable}
                            className={`relative h-14 rounded-xl flex flex-col items-center justify-center transition-all border ${
                              isUnavailable
                                ? "border-slate-100 bg-slate-50 opacity-45 cursor-not-allowed"
                                : isSelected
                                  ? "border-[#BF4B24] bg-[#BF4B24]/10 ring-1 ring-[#BF4B24]"
                                  : hasPromo
                                    ? "border-slate-900 bg-slate-50 hover:bg-slate-100 shadow-sm"
                                    : "border-slate-200 bg-white hover:border-slate-300"
                            }`}
                          >
                            {hasPromo && (
                              <span className="absolute -top-2 right-2 px-1.5 py-0.2 rounded-full bg-slate-900 text-white text-[9px] font-black shadow-2xs border border-slate-700">
                                {pricing.campaign?.badgeText} OFF
                              </span>
                            )}
                            <span
                              className={`text-xs font-bold ${
                                isUnavailable
                                  ? "text-slate-400 line-through"
                                  : isSelected
                                    ? "text-[#BF4B24]"
                                    : "text-slate-800"
                              }`}
                            >
                              {slotTime}
                            </span>
                            {isUnavailable ? (
                              <span className="text-[10px] font-medium text-slate-400 mt-0.5">
                                Ocupado
                              </span>
                            ) : hasPromo ? (
                              <div className="flex items-center gap-1 mt-0.5">
                                <span className="text-[9px] text-slate-400 line-through">
                                  R${" "}
                                  {pricing.basePrice
                                    .toFixed(2)
                                    .replace(".", ",")}
                                </span>
                                <span className="text-[10px] font-black text-slate-900">
                                  R${" "}
                                  {pricing.finalPrice
                                    .toFixed(2)
                                    .replace(".", ",")}
                                </span>
                              </div>
                            ) : (
                              <span
                                className={`text-[10px] font-medium mt-0.5 ${
                                  isSelected
                                    ? "text-[#BF4B24]"
                                    : "text-slate-500"
                                }`}
                              >
                                R${" "}
                                {pricing.finalPrice
                                  .toFixed(2)
                                  .replace(".", ",")}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="hidden md:block pt-5 border-t border-slate-100 mt-5">
                    {selectedSlots.length > 0 && (
                      <div className="space-y-1.5 mb-3">
                        {totalCampaignDiscountBRL > 0 && (
                          <div className="flex items-center justify-between text-xs bg-slate-900 text-white px-3 py-1.5 rounded-lg border border-slate-950 font-bold shadow-sm">
                            <span className="flex items-center gap-1.5">
                              <Flame className="w-3.5 h-3.5 text-amber-400" />
                              Desconto aplicado (
                              {matchedAutoCampaign?.campaignName ||
                                "Black Friday"}
                              )
                            </span>
                            <span className="text-amber-400">
                              - R${" "}
                              {totalCampaignDiscountBRL
                                .toFixed(2)
                                .replace(".", ",")}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium text-slate-600">
                            Total ({selectedSlots.length}{" "}
                            {selectedSlots.length === 1
                              ? "horário"
                              : "horários"}
                            )
                          </span>
                          <div className="text-right">
                            {totalCampaignDiscountBRL > 0 && (
                              <span className="text-xs text-slate-400 line-through mr-2">
                                R${" "}
                                {totalBaseHourlyCost
                                  .toFixed(2)
                                  .replace(".", ",")}
                              </span>
                            )}
                            <span className="text-lg font-bold text-slate-900">
                              R$ {totalHourlyCost.toFixed(2).replace(".", ",")}
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                    <Button
                      onClick={handleAction}
                      disabled={actionLoading}
                      className="w-full h-12 rounded-xl font-bold transition-all text-sm bg-[#BF4B24] hover:bg-[#9A3C1D] text-white shadow-xs cursor-pointer"
                    >
                      {actionLoading
                        ? "Processando..."
                        : selectedSlots.length > 0
                          ? `Reservar (${selectedSlots.length}h)`
                          : "Selecione um horário acima"}
                    </Button>
                  </div>
                </section>
              )}

              {activeTab === "turno" && (
                <section className="animate-in fade-in space-y-5">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 mb-2.5">
                      1. Qual turno você deseja?
                    </h2>
                    <div className="grid grid-cols-3 gap-2.5">
                      {[
                        {
                          id: "morning",
                          label: "Manhã",
                          price: pricingData.morning,
                        },
                        {
                          id: "afternoon",
                          label: "Tarde",
                          price: pricingData.afternoon,
                        },
                        {
                          id: "night",
                          label: "Noite",
                          price: pricingData.night,
                        },
                      ].map((t) => (
                        <button
                          key={t.id}
                          onClick={() => setSelectedShift(t.id as any)}
                          className={`flex flex-col items-center justify-center p-3 rounded-xl border transition-all ${
                            selectedShift === t.id
                              ? "border-[#BF4B24] bg-orange-50/60 text-[#BF4B24]"
                              : "border-slate-200 hover:border-slate-300 bg-white"
                          }`}
                        >
                          <span className="text-xs font-bold">{t.label}</span>
                          <span
                            className={`text-[10px] font-semibold mt-0.5 ${
                              selectedShift === t.id
                                ? "text-[#BF4B24]"
                                : "text-slate-500"
                            }`}
                          >
                            {t.price ? `R$ ${t.price}` : "--"}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 mb-2.5">
                      2. Quais dias da semana?
                    </h2>
                    <div className="flex gap-2 justify-between">
                      {["D", "S", "T", "Q", "Q", "S", "S"].map(
                        (day: string, i: number) => (
                          <button
                            key={i}
                            onClick={() => toggleDay(i)}
                            className={`w-10 h-10 rounded-xl text-xs font-bold transition-all ${
                              selectedDays.includes(i)
                                ? "bg-slate-900 text-white"
                                : "bg-stone-100 text-slate-600 hover:bg-stone-200"
                            }`}
                          >
                            {day}
                          </button>
                        ),
                      )}
                    </div>
                  </div>
                  <div className="bg-stone-50 border border-stone-200 p-3.5 rounded-xl flex gap-3">
                    <Shield className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Locações de turnos fixos são combinadas diretamente pelo{" "}
                      <strong className="font-bold text-slate-800">
                        Chat Seguro
                      </strong>{" "}
                      da plataforma.
                    </p>
                  </div>
                  <div className="hidden md:block pt-4 border-t border-slate-100">
                    <div className="flex justify-between items-end mb-3">
                      <span className="text-xs font-semibold text-slate-500">
                        Estimativa semanal
                      </span>
                      <span className="text-xl font-bold text-slate-900">
                        R$ {totalShiftCost.toFixed(2)}
                      </span>
                    </div>
                    <Button
                      onClick={handleAction}
                      disabled={
                        actionLoading ||
                        !selectedShift ||
                        selectedDays.length === 0
                      }
                      className="w-full h-12 rounded-xl font-bold bg-slate-900 hover:bg-slate-800 text-white gap-2"
                    >
                      {actionLoading ? (
                        "Processando..."
                      ) : (
                        <>
                          <MessageSquare className="w-4 h-4" /> Solicitar
                          Proposta
                        </>
                      )}
                    </Button>
                  </div>
                </section>
              )}

              {activeTab === "fixo" && (
                <section className="animate-in fade-in space-y-5">
                  <div className="text-center py-6 bg-stone-50 rounded-xl border border-stone-200">
                    <p className="text-xs font-semibold text-slate-500 mb-1">
                      Mensalidade (Sala Exclusiva)
                    </p>
                    <h3 className="text-2xl font-bold text-slate-900">
                      {pricingData.monthly ? `R$ ${pricingData.monthly}` : "--"}
                    </h3>
                  </div>
                  <div className="bg-stone-50 border border-stone-200 p-3.5 rounded-xl flex gap-3">
                    <Shield className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 leading-relaxed">
                      No contrato mensal você conta com exclusividade na sala e
                      pode optar pelo modo Coanfitrião para sublocar seus
                      horários vagos.
                    </p>
                  </div>
                  <div className="hidden md:block pt-4 border-t border-slate-100">
                    <Button
                      onClick={handleAction}
                      disabled={actionLoading}
                      className="w-full h-12 rounded-xl font-bold bg-slate-900 hover:bg-slate-800 text-white gap-2"
                    >
                      {actionLoading ? (
                        "Processando..."
                      ) : (
                        <>
                          <MessageSquare className="w-4 h-4" /> Iniciar
                          Negociação
                        </>
                      )}
                    </Button>
                  </div>
                </section>
              )}
            </div>
          </div>

          <div className="order-3 lg:order-3 lg:col-span-7 lg:col-start-1 pt-6 border-t border-slate-100 lg:border-none lg:pt-0">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-lg font-bold text-slate-900">
                Avaliações de profissionais
              </h2>
              <div className="flex items-center gap-1.5">
                <Star className="w-4 h-4 fill-amber-500 text-amber-500" />
                <span className="font-bold text-base text-slate-900">
                  {avgRating}
                </span>
                <span className="text-xs font-medium text-slate-500">
                  ({reviews.length})
                </span>
              </div>
            </div>

            {reviews.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide mb-5 pb-1">
                <button
                  onClick={() => setReviewFilter(0)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all shrink-0 border ${
                    reviewFilter === 0
                      ? "bg-slate-900 text-white border-slate-900"
                      : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  Todas
                </button>
                {[5, 4, 3, 2, 1].map((star: number) => {
                  const count = reviews.filter(
                    (r: any) => r.rating === star,
                  ).length;
                  if (count === 0) return null;
                  return (
                    <button
                      key={star}
                      onClick={() => setReviewFilter(star)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all shrink-0 flex items-center gap-1 border ${
                        reviewFilter === star
                          ? "bg-stone-100 text-slate-900 border-slate-300"
                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {star}{" "}
                      <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                      <span className="text-[10px] text-slate-400 ml-0.5">
                        ({count})
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {loadingReviews ? (
              <div className="flex justify-center py-10">
                <Loader2 className="w-6 h-6 animate-spin text-slate-300" />
              </div>
            ) : reviews.length === 0 ? (
              <div className="text-center py-10 bg-stone-50 rounded-2xl border border-stone-200/70">
                <p className="font-bold text-slate-800 text-sm">
                  Este consultório ainda não possui avaliações
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  As avaliações são feitas exclusivamente por profissionais após
                  o uso da sala.
                </p>
              </div>
            ) : filteredReviews.length === 0 ? (
              <div className="text-center py-8 text-slate-500 text-xs font-medium">
                Nenhuma avaliação com esta nota.
              </div>
            ) : (
              <div className="space-y-4">
                {filteredReviews.map((review: any) => {
                  const hasComment =
                    review.comment && review.comment.trim().length > 0;
                  return (
                    <div
                      key={review.id}
                      className="bg-white p-5 rounded-2xl border border-slate-200/80"
                    >
                      <div className="flex items-center gap-3 mb-3">
                        <div className="w-10 h-10 rounded-full overflow-hidden bg-stone-100 border border-stone-200 shrink-0">
                          {review.profiles?.avatar_url ? (
                            <img
                              src={review.profiles.avatar_url}
                              alt="Avatar"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-slate-400">
                              <User className="w-5 h-5" />
                            </div>
                          )}
                        </div>
                        <div>
                          <p className="font-bold text-sm text-slate-900">
                            {review.profiles?.full_name ||
                              "Profissional Verificado"}
                          </p>
                          <p className="text-[11px] font-medium text-slate-400">
                            {format(
                              parseISO(review.created_at),
                              "dd 'de' MMM, yyyy",
                              {
                                locale: ptBR,
                              },
                            )}
                          </p>
                        </div>
                        <div className="ml-auto flex items-center gap-1 bg-stone-100 px-2.5 py-1 rounded-lg">
                          <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                          <span className="font-bold text-xs text-slate-800">
                            {Number(review.rating).toFixed(1)}
                          </span>
                        </div>
                      </div>
                      {hasComment && (
                        <p className="text-slate-600 text-sm leading-relaxed">
                          &ldquo;{review.comment}&rdquo;
                        </p>
                      )}
                      {review.host_reply && (
                        <div className="mt-3.5 p-3.5 bg-stone-50 rounded-xl border border-stone-200/70">
                          <p className="text-xs font-bold text-slate-800 mb-1 flex items-center gap-1">
                            <Check className="w-3.5 h-3.5 text-[#BF4B24]" />{" "}
                            Resposta da Clínica
                          </p>
                          <p className="text-xs text-slate-600">
                            {review.host_reply}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="md:hidden fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 px-5 py-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] flex items-center justify-between shadow-[0_-8px_30px_rgba(15,23,42,0.08)] z-50">
        <div onClick={scrollToBookingSection} className="cursor-pointer pr-2">
          <p className="text-[11px] font-semibold text-slate-500">
            {activeTab === "hora"
              ? selectedSlots.length > 0
                ? `${selectedSlots.length} ${selectedSlots.length === 1 ? "horário selecionado" : "horários selecionados"}`
                : "A partir de"
              : activeTab === "turno"
                ? "Estimativa semanal"
                : "Contrato mensal"}
          </p>
          <div className="flex items-baseline gap-1.5">
            {activeTab === "hora" && totalCampaignDiscountBRL > 0 && (
              <span className="text-xs text-slate-400 line-through">
                R$ {totalBaseHourlyCost.toFixed(2).replace(".", ",")}
              </span>
            )}
            <span className="text-xl font-bold text-slate-900">
              R${" "}
              {activeTab === "hora"
                ? selectedSlots.length > 0
                  ? totalHourlyCost.toFixed(2).replace(".", ",")
                  : getBasePrice()
                : activeTab === "turno"
                  ? totalShiftCost
                  : pricingData.monthly || 0}
            </span>
            {activeTab === "hora" && selectedSlots.length === 0 && (
              <span className="text-xs font-medium text-slate-500">/hora</span>
            )}
          </div>
          {activeTab === "hora" && totalCampaignDiscountBRL > 0 ? (
            <span className="text-[11px] font-bold text-slate-900 flex items-center gap-1 mt-0.5">
              <Flame className="w-3 h-3 text-[#BF4B24]" />
              Economia de R${" "}
              {totalCampaignDiscountBRL.toFixed(2).replace(".", ",")} aplicada
            </span>
          ) : (
            activeTab === "hora" &&
            selectedSlots.length === 0 && (
              <span className="text-[11px] font-semibold text-[#BF4B24] underline underline-offset-2 block">
                No Pass+ sai a R${" "}
                {bestHourlyRateInPass.toFixed(2).replace(".", ",")}/h
              </span>
            )
          )}
        </div>

        {activeTab === "hora" ? (
          <Button
            onClick={() => {
              if (selectedSlots.length === 0) {
                scrollToBookingSection();
              } else {
                handleAction();
              }
            }}
            disabled={actionLoading}
            className="h-12 px-6 rounded-xl font-bold transition-all min-w-[165px] text-sm bg-[#BF4B24] hover:bg-[#9A3C1D] text-white shadow-sm active:scale-95"
          >
            {actionLoading
              ? "Processando..."
              : selectedSlots.length > 0
                ? `Reservar (${selectedSlots.length}h)`
                : "Ver horários"}
          </Button>
        ) : (
          <Button
            onClick={() => {
              if (
                activeTab === "turno" &&
                (!selectedShift || selectedDays.length === 0)
              ) {
                scrollToBookingSection();
              } else {
                handleAction();
              }
            }}
            disabled={actionLoading}
            className="h-12 px-6 rounded-xl font-bold bg-slate-900 hover:bg-slate-800 text-white min-w-[165px] text-sm flex gap-2 active:scale-95"
          >
            {actionLoading ? (
              "Processando..."
            ) : activeTab === "turno" &&
              (!selectedShift || selectedDays.length === 0) ? (
              "Escolher turno"
            ) : (
              <>
                <MessageSquare className="w-4 h-4" /> Negociar
              </>
            )}
          </Button>
        )}
      </div>

      {isAllPhotosOpen && (
        <div className="fixed inset-0 z-[150] bg-white flex flex-col animate-in fade-in duration-200">
          <div className="flex-none p-4 flex justify-between items-center bg-white border-b border-slate-100 z-10 sticky top-0">
            <button
              onClick={() => setIsAllPhotosOpen(false)}
              className="p-2 hover:bg-slate-100 rounded-full transition-colors"
            >
              <ArrowLeft className="w-5 h-5 text-slate-900" />
            </button>
            <span className="font-bold text-slate-900 text-sm">
              Fotos do espaço ({allImages.length})
            </span>
            <button
              onClick={handleShare}
              className="p-2 hover:bg-slate-100 rounded-full transition-colors"
            >
              <Share className="w-4 h-4 text-slate-900" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto bg-white px-2 py-4 md:px-6">
            <div className="grid grid-cols-2 gap-1.5 md:max-w-4xl md:mx-auto md:gap-4">
              {allImages.map((img: string, idx: number) => {
                const isFullWidth = idx % 3 === 0;
                return (
                  <div
                    key={idx}
                    onClick={() => openLightbox(idx)}
                    className={`relative w-full bg-slate-100 cursor-pointer overflow-hidden rounded-lg md:rounded-2xl group ${
                      isFullWidth
                        ? "col-span-2 h-[35vh] md:h-[60vh]"
                        : "col-span-1 h-[25vh] md:h-[40vh]"
                    }`}
                  >
                    <Image
                      src={img}
                      alt={`Foto ${idx + 1}`}
                      fill
                      className="object-cover transition-transform duration-300 group-hover:scale-105"
                      sizes="(max-width: 768px) 100vw, 80vw"
                      priority={idx < 3}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {isLightboxOpen && (
        <div className="fixed inset-0 z-[200] bg-black text-white flex flex-col animate-in fade-in zoom-in-95 duration-200">
          <div className="flex-none p-4 flex justify-between items-center bg-transparent z-20 absolute top-0 w-full">
            <button
              onClick={() => setIsLightboxOpen(false)}
              className="p-2 hover:bg-white/10 rounded-full transition-colors"
            >
              <ArrowLeft className="w-6 h-6 text-white" />
            </button>
            <span className="font-medium text-sm tracking-widest bg-black/50 px-3 py-1 rounded-full">
              {currentPhotoIndex + 1} / {allImages.length}
            </span>
            <button
              onClick={handleShare}
              className="p-2 hover:bg-white/10 rounded-full transition-colors"
            >
              <Share className="w-5 h-5 text-white" />
            </button>
          </div>
          <div className="flex-1 relative flex items-center justify-center w-full h-full overflow-hidden">
            <button
              onClick={prevPhoto}
              disabled={currentPhotoIndex === 0}
              className={`hidden md:flex absolute left-8 z-20 p-3 rounded-full transition-all border border-white/20 ${
                currentPhotoIndex === 0
                  ? "bg-white/5 text-white/30 cursor-not-allowed border-transparent"
                  : "bg-white/10 hover:bg-white/20 text-white"
              }`}
            >
              <ChevronLeft className="w-8 h-8" />
            </button>
            <div
              ref={lightboxRef}
              onScroll={handleLightboxScroll}
              className="w-full h-full flex overflow-x-auto snap-x snap-mandatory scrollbar-hide scroll-smooth items-center"
            >
              {allImages.map((img: string, idx: number) => (
                <div
                  key={idx}
                  className="relative w-full h-full shrink-0 snap-center snap-always flex items-center justify-center p-0 md:p-16"
                >
                  <Image
                    src={img}
                    alt={`Foto ampliada ${idx + 1}`}
                    fill
                    className="object-contain"
                    sizes="100vw"
                    priority={Math.abs(currentPhotoIndex - idx) <= 1}
                  />
                </div>
              ))}
            </div>
            <button
              onClick={nextPhoto}
              disabled={currentPhotoIndex === allImages.length - 1}
              className={`hidden md:flex absolute right-8 z-20 p-3 rounded-full transition-all border border-white/20 ${
                currentPhotoIndex === allImages.length - 1
                  ? "bg-white/5 text-white/30 cursor-not-allowed border-transparent"
                  : "bg-white/10 hover:bg-white/20 text-white"
              }`}
            >
              <ChevronRight className="w-8 h-8" />
            </button>
          </div>
        </div>
      )}

      {showProfileModal && (
        <div className="fixed inset-0 z-[250] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl p-6 md:p-8 max-w-sm w-full shadow-xl relative">
            <div className="w-12 h-12 bg-stone-100 border border-stone-200 rounded-xl flex items-center justify-center mb-4 mx-auto">
              <ShieldCheck className="w-6 h-6 text-[#BF4B24]" />
            </div>
            <h3 className="text-lg font-bold text-center text-slate-900 mb-2">
              Complete seus dados para reservar
            </h3>
            <p className="text-xs text-center text-slate-600 mb-6 leading-relaxed">
              Para segurança da clínica e emissão do seu comprovante de acesso,
              precisamos que você preencha seu CPF e endereço no perfil. Leva
              menos de 1 minuto.
            </p>
            <div className="space-y-2.5">
              <Button
                onClick={() => {
                  setShowProfileModal(false);
                  if (onNavigateToProfile) onNavigateToProfile();
                }}
                className="w-full h-11 rounded-xl font-bold bg-[#BF4B24] hover:bg-[#9A3C1D] text-white"
              >
                Completar meu perfil
              </Button>
              <Button
                onClick={() => setShowProfileModal(false)}
                variant="ghost"
                className="w-full h-11 rounded-xl font-semibold text-slate-500 hover:bg-slate-50"
              >
                Agora não
              </Button>
            </div>
          </div>
        </div>
      )}

      <CheckoutModal
        isOpen={isCheckoutOpen}
        onClose={handleCheckoutClose}
        onConfirm={(method, appliedCoupon, cardData) =>
          handleConfirmCheckout(method, appliedCoupon, cardData)
        }
        onSuccess={() => {
          bookingConfirmedRef.current = true;
          fetchRoomBookings();
        }}
        loading={actionLoading}
        summary={checkoutSummary}
        room={roomData}
        selectedSlots={selectedSlots}
        selectedDate={selectedDate || new Date()}
        totalBaseBRL={totalHourlyCost}
        pixQrCode={pixQrCode}
        pixCopyPaste={pixCopyPaste}
        activeBookingId={activeBookingId}
        campaignInfo={checkoutCampaignInfo}
      />
    </div>
  );
}
