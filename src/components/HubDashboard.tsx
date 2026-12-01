"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { RiskDisclosureDocument } from "@/lib/compliance/risk-disclosure";
import {
  CAMPAIGN_FEE_CAP_TOKENS,
  CAMPAIGN_FEE_PERCENT,
  MIN_WITHDRAWAL_TOKENS,
  WITHDRAWAL_FLAT_FEE_TOKENS,
  calculateCampaignFee,
  calculateWithdrawalBreakdown,
} from "@/lib/economics";
import { detectPlatformFromUrl } from "@/lib/validation";
import {
  IdleLogoutGuard,
  clearIdleSessionStorage,
} from "@/components/IdleLogoutGuard";

type UserRole = "USER" | "BUYER" | "ADMIN";
type ActionType = "FOLLOW" | "LIKE" | "COMMENT" | "SHARE";
type PromotionActionType = "LIKE" | "COMMENT" | "SHARE" | "FOLLOW";
type OtpPurpose = "REGISTER" | "DEPOSIT" | "WITHDRAWAL";
type WorkspaceTab = "earn" | "promote" | "wallet";
type HistoryTab = "deposits" | "withdrawals";

interface SocialHandles {
  instagram?: string;
  facebook?: string;
  x?: string;
  youtube?: string;
  tiktok?: string;
}

interface UserInfo {
  id: string;
  email: string;
  name: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  phone: string | null;
  bkashNumber: string | null;
  socialHandles: SocialHandles | null;
  role: UserRole;
  availableTokens: number;
  profileCompleted: boolean;
  hasAcceptedLatestTerms: boolean;
  registerOtpVerified?: boolean;
  isSuspended?: boolean;
  createdAt: string;
}

interface CampaignItem {
  id: string;
  creatorHandle: string;
  platform: string;
  actionType: ActionType;
  targetUrl: string;
  description: string;
  previewImageUrl: string | null;
  previewTitle: string | null;
  rewardTokens: number;
  feeTokens?: number;
  platformFeeTokens?: number;
  totalTasks: number;
  completedTasks: number;
  escrowTokens?: number;
  lockedTokens?: number;
  status: string;
  createdAt: string;
  buyerPhoneMasked?: string;
  isOwner: boolean;
  hasClaimed?: boolean;
}

interface DepositItem {
  id: string;
  senderBkash: string;
  bkashTrxId: string;
  bdtAmount: number;
  tokensRequested: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  adminNote: string | null;
  createdAt: string;
}

interface WithdrawalItem {
  id: string;
  bkashPhone: string;
  tokensAmount: number;
  tokensRequested?: number;
  feeTokens?: number;
  netTokens?: number;
  bdtAmount: string;
  status: string;
  bkashTrxId: string | null;
  createdAt: string;
}

interface HubConfig {
  tokenToBdtRate: number;
  platformFeePercent: number;
  platformFeeCapTokens?: number;
  signupBonusTokens: number;
  minWithdrawalTokens: number;
  withdrawalFeeTokens?: number;
  bkashMerchantNumber: string;
}

interface HubDashboardProps {
  riskDisclosure: RiskDisclosureDocument;
}

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  google_oauth_failed:
    "Google sign-in was cancelled or failed. Please try again.",
  invalid_oauth_state: "Invalid OAuth state. Please start Google sign-in again.",
  token_exchange_failed: "Could not complete Google token exchange.",
  missing_access_token: "Google did not return an access token.",
  userinfo_failed: "Could not retrieve your Google profile.",
  email_not_verified: "Your Google account email must be verified to register.",
  account_suspended:
    "Your account is suspended due to policy or clawback review.",
  google_callback_error:
    "An unexpected error occurred during Google sign-in.",
};

const ACTION_BADGE_STYLES: Record<ActionType, string> = {
  FOLLOW: "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
  LIKE: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  COMMENT: "bg-amber-50 text-amber-700 ring-amber-600/20",
  SHARE: "bg-sky-50 text-sky-700 ring-sky-600/20",
};

const ACTION_CTA_LABELS: Record<ActionType, string> = {
  LIKE: "Like Post",
  COMMENT: "Comment on Post",
  SHARE: "Share Post",
  FOLLOW: "Follow Account",
};

const PLATFORM_LABELS: Record<string, string> = {
  FACEBOOK: "Facebook",
  INSTAGRAM: "Instagram",
  X: "X",
  YOUTUBE: "YouTube",
  TIKTOK: "TikTok",
  OTHER: "Social",
  SOCIAL: "Social",
};

const PLATFORM_BADGE_STYLES: Record<string, string> = {
  FACEBOOK: "bg-blue-50 text-blue-700 ring-blue-600/20",
  INSTAGRAM: "bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-600/20",
  X: "bg-slate-900 text-white ring-slate-900/20",
  YOUTUBE: "bg-rose-50 text-rose-700 ring-rose-600/20",
  TIKTOK: "bg-cyan-50 text-cyan-800 ring-cyan-600/20",
  OTHER: "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
  SOCIAL: "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
};

const PLATFORM_AVATAR_STYLES: Record<string, string> = {
  FACEBOOK: "bg-blue-600 text-white",
  INSTAGRAM: "bg-gradient-to-br from-fuchsia-600 to-amber-500 text-white",
  X: "bg-slate-900 text-white",
  YOUTUBE: "bg-rose-600 text-white",
  TIKTOK: "bg-slate-900 text-cyan-300",
  OTHER: "bg-indigo-600 text-white",
  SOCIAL: "bg-indigo-600 text-white",
};

const ENGAGEMENT_OPTIONS: Array<{
  type: PromotionActionType;
  label: string;
  hint: string;
}> = [
  {
    type: "LIKE",
    label: "Like",
    hint: "Heart or thumbs-up the post",
  },
  {
    type: "COMMENT",
    label: "Comment",
    hint: "Write a genuine reply",
  },
  {
    type: "SHARE",
    label: "Share",
    hint: "Repost or share publicly",
  },
  {
    type: "FOLLOW",
    label: "Follow",
    hint: "Follow creator profile or page",
  },
];

function ActionIcon({
  type,
  className = "h-4 w-4",
}: {
  type: ActionType;
  className?: string;
}) {
  switch (type) {
    case "LIKE":
      return (
        <svg
          className={className}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
        </svg>
      );
    case "COMMENT":
      return (
        <svg
          className={className}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
        </svg>
      );
    case "SHARE":
      return (
        <svg
          className={className}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <line x1="8.59" x2="15.42" y1="13.51" y2="17.49" />
          <line x1="15.41" x2="8.59" y1="6.51" y2="10.49" />
        </svg>
      );
    case "FOLLOW":
      return (
        <svg
          className={className}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <line x1="19" x2="19" y1="8" y2="14" />
          <line x1="22" x2="16" y1="11" y2="11" />
        </svg>
      );
  }
}

const PLATFORM_BLUR_GRADIENTS: Record<string, string> = {
  FACEBOOK: "from-blue-600/35 via-indigo-400/25 to-sky-300/35",
  INSTAGRAM: "from-fuchsia-500/35 via-rose-400/25 to-amber-300/35",
  X: "from-slate-800/30 via-slate-500/25 to-indigo-400/25",
  YOUTUBE: "from-rose-600/35 via-red-400/25 to-slate-300/35",
  TIKTOK: "from-cyan-500/35 via-slate-700/25 to-fuchsia-500/35",
  OTHER: "from-indigo-500/35 via-emerald-400/25 to-sky-300/35",
  SOCIAL: "from-indigo-500/35 via-emerald-400/25 to-sky-300/35",
};

function maskHandleForPrivacy(handle: string): string {
  const trimmed = handle.trim();
  if (!trimmed) return "@cr****or";
  if (/^https?:\/\//i.test(trimmed)) return "@cr****or";
  const hasAt = trimmed.startsWith("@");
  const core = hasAt ? trimmed.slice(1) : trimmed;
  if (core.includes("****")) return trimmed;
  let maskedCore: string;
  if (core.length <= 2) {
    maskedCore = `${core.slice(0, 1)}${"*".repeat(Math.max(2, core.length))}`;
  } else if (core.length <= 4) {
    maskedCore = `${core.slice(0, 1)}****${core.slice(-1)}`;
  } else {
    maskedCore = `${core.slice(0, 2)}****${core.slice(-2)}`;
  }
  return hasAt ? `@${maskedCore}` : maskedCore;
}

function sanitizePreviewTitleForDisplay(
  title: string | null | undefined
): string | null {
  if (!title) return null;
  const cleaned = title.replace(/https?:\/\/\S+/gi, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function isValidPreviewImageSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (
    trimmed.startsWith("https://") ||
    /^data:image\/(jpeg|png|webp);base64,/i.test(trimmed)
  ) {
    return trimmed;
  }
  return null;
}

async function compressScreenshotToDataUrl(file: File): Promise<string> {
  const allowedTypes = ["image/png", "image/jpeg", "image/webp"];
  if (!allowedTypes.includes(file.type)) {
    throw new Error("Please select a PNG, JPEG, or WEBP image.");
  }
  if (file.size > 1.5 * 1024 * 1024) {
    throw new Error("Screenshot must be 1.5MB or smaller.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new window.Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image file."));
      el.src = objectUrl;
    });

    const maxWidth = 800;
    const scale = img.width > maxWidth ? maxWidth / img.width : 1;
    const targetWidth = Math.max(1, Math.round(img.width * scale));
    const targetHeight = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas image compression is unavailable.");
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const maxDataLen = 350 * 1024;
    let dataUrl = canvas.toDataURL("image/jpeg", 0.75);
    if (dataUrl.length > maxDataLen) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.55);
    }
    if (dataUrl.length > maxDataLen) {
      throw new Error(
        "Compressed screenshot still exceeds 350KB. Please choose a smaller image."
      );
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function LockPrivacyIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function SocialPostMediaPreview({
  platform,
  previewImageUrl,
  previewTitle,
  isImageBroken,
  onImageError,
  isPeeked = false,
  onTogglePeek,
}: {
  platform: string;
  previewImageUrl: string | null | undefined;
  previewTitle: string | null | undefined;
  isImageBroken?: boolean;
  onImageError?: () => void;
  isPeeked?: boolean;
  onTogglePeek?: () => void;
}) {
  const safeImage = !isImageBroken
    ? isValidPreviewImageSrc(previewImageUrl)
    : null;
  const platformLabel = PLATFORM_LABELS[platform] ?? "Social";
  const gradientClass =
    PLATFORM_BLUR_GRADIENTS[platform] ?? PLATFORM_BLUR_GRADIENTS.SOCIAL;
  const cleanTitle = sanitizePreviewTitleForDisplay(previewTitle);

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
      {safeImage ? (
        <Image
          src={safeImage}
          alt={cleanTitle || `${platformLabel} post preview`}
          width={800}
          height={450}
          unoptimized
          referrerPolicy="no-referrer"
          onError={onImageError}
          className={`h-full w-full object-cover transition duration-300 ${
            isPeeked ? "blur-none scale-100 brightness-100" : "blur-md scale-105 brightness-95"
          }`}
        />
      ) : (
        <div
          aria-hidden="true"
          className={`relative flex h-full w-full items-center justify-center bg-gradient-to-br ${gradientClass} p-4`}
        >
          {/* Abstract blurred photo backdrop shapes */}
          <div className="pointer-events-none absolute -left-8 -top-8 h-32 w-32 rounded-full bg-white/40 blur-xl" />
          <div className="pointer-events-none absolute -bottom-10 -right-8 h-36 w-36 rounded-full bg-slate-900/15 blur-xl" />

          {/* Blurred mock social-post skeleton */}
          <div className="pointer-events-none w-full max-w-[88%] select-none rounded-xl border border-white/60 bg-white/75 p-3.5 shadow-xs blur-[5px]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-7 w-7 rounded-full bg-slate-400/70" />
                <div className="space-y-1">
                  <div className="h-2.5 w-24 rounded-full bg-slate-500/70" />
                  <div className="h-2 w-14 rounded-full bg-slate-400/60" />
                </div>
              </div>
              <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500/70">
                {platformLabel}
              </span>
            </div>

            <div className="mt-3 h-16 w-full rounded-lg bg-gradient-to-tr from-slate-300/80 via-slate-200/80 to-white/70" />

            <div className="mt-2.5 space-y-1.5">
              <div className="h-2 w-4/5 rounded-full bg-slate-400/65" />
              <div className="h-2 w-3/5 rounded-full bg-slate-400/50" />
            </div>
          </div>

          <span className="pointer-events-none absolute bottom-2.5 right-3 text-[10px] font-bold uppercase tracking-widest text-slate-700/40">
            {platformLabel}
          </span>
        </div>
      )}

      {/* Privacy Overlay Pill */}
      {!isPeeked ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-3">
          <div className="pointer-events-auto inline-flex max-w-full flex-wrap items-center justify-center gap-2 rounded-full border border-slate-200/80 bg-white/85 px-3.5 py-2 text-[11px] font-semibold text-slate-800 shadow-xs backdrop-blur-md">
            <LockPrivacyIcon className="h-3.5 w-3.5 shrink-0 text-slate-700" />
            <span>Blurred for privacy • Click Open Post to view</span>
            {safeImage && onTogglePeek && (
              <button
                type="button"
                onClick={onTogglePeek}
                className="rounded-full bg-slate-900/10 px-2 py-0.5 text-[10px] font-bold text-slate-800 transition hover:bg-slate-900/20"
              >
                Peek
              </button>
            )}
          </div>
        </div>
      ) : (
        safeImage &&
        onTogglePeek && (
          <div className="absolute right-2.5 top-2.5">
            <button
              type="button"
              onClick={onTogglePeek}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200/80 bg-white/90 px-2.5 py-1 text-[10px] font-semibold text-slate-800 shadow-xs backdrop-blur-md transition hover:bg-white"
            >
              <LockPrivacyIcon className="h-3 w-3" />
              Blur
            </button>
          </div>
        )
      )}
    </div>
  );
}

const SOCIAL_PLATFORMS: Array<{
  key: keyof SocialHandles;
  label: string;
  tag: string;
  placeholder: string;
}> = [
  {
    key: "instagram",
    label: "Instagram",
    tag: "IG",
    placeholder: "@handle or profile link",
  },
  {
    key: "facebook",
    label: "Facebook",
    tag: "FB",
    placeholder: "Profile name or URL",
  },
  {
    key: "x",
    label: "X (Twitter)",
    tag: "X",
    placeholder: "@handle or profile link",
  },
  {
    key: "youtube",
    label: "YouTube",
    tag: "YT",
    placeholder: "@channel or URL",
  },
  {
    key: "tiktok",
    label: "TikTok",
    tag: "TT",
    placeholder: "@handle or profile link",
  },
];

function getDefaultSocialHandle(handles: SocialHandles | null): string {
  if (!handles) return "";
  for (const platform of SOCIAL_PLATFORMS) {
    const val = handles[platform.key]?.trim();
    if (val) return val;
  }
  return "";
}

function AvatarPreview({
  src,
  fallback,
  sizeClass = "h-9 w-9 text-xs",
}: {
  src: string | null | undefined;
  fallback: string;
  sizeClass?: string;
}) {
  const validSrc =
    src && src.trim().startsWith("https://") ? src.trim() : null;
  if (validSrc) {
    return (
      <Image
        src={validSrc}
        alt={fallback}
        width={64}
        height={64}
        unoptimized
        referrerPolicy="no-referrer"
        className={`${sizeClass} shrink-0 rounded-full object-cover ring-1 ring-slate-200`}
      />
    );
  }
  return (
    <span
      className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full bg-indigo-600 font-bold text-white`}
    >
      {fallback.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function HubDashboard({ riskDisclosure }: HubDashboardProps) {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [config, setConfig] = useState<HubConfig>({
    tokenToBdtRate: 0.1,
    platformFeePercent: CAMPAIGN_FEE_PERCENT,
    platformFeeCapTokens: CAMPAIGN_FEE_CAP_TOKENS,
    signupBonusTokens: 500,
    minWithdrawalTokens: MIN_WITHDRAWAL_TOKENS,
    withdrawalFeeTokens: WITHDRAWAL_FLAT_FEE_TOKENS,
    bkashMerchantNumber: "01XXXXXXXXX",
  });
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [deposits, setDeposits] = useState<DepositItem[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Navigation & UI state
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("earn");
  const [historyTab, setHistoryTab] = useState<HistoryTab>("deposits");
  const [openClaimId, setOpenClaimId] = useState<string | null>(null);
  const [copiedMerchant, setCopiedMerchant] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);

  // Onboarding Profile + Consent state
  const [onbDisplayName, setOnbDisplayName] = useState("");
  const [onbAvatarUrl, setOnbAvatarUrl] = useState("");
  const [onbPhone, setOnbPhone] = useState("");
  const [onbBkash, setOnbBkash] = useState("");
  const [sameAsPhone, setSameAsPhone] = useState(false);
  const [onbHandles, setOnbHandles] = useState<SocialHandles>({});
  const [acknowledgePlatformRisk, setAcknowledgePlatformRisk] = useState(false);
  const [acknowledgeTokenRules, setAcknowledgeTokenRules] = useState(false);
  const [onbOtpCode, setOnbOtpCode] = useState("");
  const [onbOtpCooldown, setOnbOtpCooldown] = useState(0);
  const [onbOtpSentEmail, setOnbOtpSentEmail] = useState<string | null>(null);
  const [onbOtpError, setOnbOtpError] = useState<string | null>(null);
  const [onbOtpExpiresAt, setOnbOtpExpiresAt] = useState<number | null>(null);
  const [onbOtpRemainingSec, setOnbOtpRemainingSec] = useState(0);

  // Profile Edit Modal state
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editAvatarUrl, setEditAvatarUrl] = useState("");
  const [editBkash, setEditBkash] = useState("");
  const [editHandles, setEditHandles] = useState<SocialHandles>({});

  // Campaign form state
  const [creatorHandle, setCreatorHandle] = useState("");
  const [actionType, setActionType] = useState<PromotionActionType>("LIKE");
  const [targetUrl, setTargetUrl] = useState("");
  const [description, setDescription] = useState("");
  const [previewImageUrl, setPreviewImageUrl] = useState("");
  const [previewTitle, setPreviewTitle] = useState("");
  const [manualPreviewImage, setManualPreviewImage] = useState(false);
  const [previewFetching, setPreviewFetching] = useState(false);
  const [compressingScreenshot, setCompressingScreenshot] = useState(false);
  const [rewardTokens, setRewardTokens] = useState(10);
  const [totalTasks, setTotalTasks] = useState(10);
  const [failedPreviewUrls, setFailedPreviewUrls] = useState<
    Record<string, boolean>
  >({});
  const [peekedCards, setPeekedCards] = useState<Record<string, boolean>>({});

  // Deposit form state
  const [senderBkash, setSenderBkash] = useState("");
  const [depositTrxId, setDepositTrxId] = useState("");
  const [depositBdt, setDepositBdt] = useState(100);
  const [depositOtpCode, setDepositOtpCode] = useState("");
  const [depositOtpCooldown, setDepositOtpCooldown] = useState(0);

  // Withdrawal form state
  const [bkashPhone, setBkashPhone] = useState("");
  const [withdrawTokens, setWithdrawTokens] = useState(MIN_WITHDRAWAL_TOKENS);
  const [withdrawOtpCode, setWithdrawOtpCode] = useState("");
  const [withdrawOtpCooldown, setWithdrawOtpCooldown] = useState(0);

  // Per-campaign inline claim form state
  const [claimInputs, setClaimInputs] = useState<
    Record<string, { socialHandle: string; proofUrl: string }>
  >({});

  const [submitting, setSubmitting] = useState<string | null>(null);

  const hydrateUserForms = useCallback((u: UserInfo) => {
    setOnbDisplayName((prev) => prev || u.displayName || u.name || "");
    setOnbAvatarUrl((prev) => prev || u.avatarUrl || "");
    setOnbPhone((prev) => prev || u.phone || "");
    setOnbBkash((prev) => prev || u.bkashNumber || "");
    if (u.socialHandles) {
      setOnbHandles((prev) =>
        Object.keys(prev).length > 0 ? prev : u.socialHandles ?? {}
      );
    }

    setEditDisplayName(u.displayName || u.name || "");
    setEditAvatarUrl(u.avatarUrl || "");
    setEditBkash(u.bkashNumber || "");
    setEditHandles(u.socialHandles ?? {});

    if (u.bkashNumber) {
      setSenderBkash((prev) => prev || u.bkashNumber || "");
      setBkashPhone((prev) => prev || u.bkashNumber || "");
    }

    const defaultHandle = getDefaultSocialHandle(u.socialHandles);
    if (defaultHandle) {
      setCreatorHandle((prev) => prev || defaultHandle);
    }
  }, []);

  const fetchDashboardState = useCallback(async () => {
    const meRes = await fetch("/api/auth/me", { cache: "no-store" });

    let nextUser: UserInfo | null = null;
    let nextConfig: HubConfig | null = null;
    let nextDeposits: DepositItem[] = [];
    let nextWithdrawals: WithdrawalItem[] = [];
    let nextCampaigns: CampaignItem[] = [];

    if (meRes.ok) {
      const meData = await meRes.json();
      nextUser = meData.user ?? null;
      nextConfig = meData.config ?? null;

      if (nextUser && !nextUser.isSuspended) {
        const isUserActivated = Boolean(
          nextUser.profileCompleted && nextUser.hasAcceptedLatestTerms
        );
        const [wdRes, depRes, campRes] = await Promise.all([
          fetch("/api/withdrawals", { cache: "no-store" }),
          fetch("/api/deposits", { cache: "no-store" }),
          isUserActivated
            ? fetch("/api/campaigns", { cache: "no-store" })
            : Promise.resolve(null),
        ]);
        if (wdRes.ok) {
          const wdData = await wdRes.json();
          nextWithdrawals = wdData.withdrawals ?? [];
        }
        if (depRes.ok) {
          const depData = await depRes.json();
          nextDeposits = depData.deposits ?? [];
        }
        if (campRes?.ok) {
          const campData = await campRes.json();
          nextCampaigns = campData.campaigns ?? [];
        }
      }
    }

    return {
      nextUser,
      nextConfig,
      nextDeposits,
      nextWithdrawals,
      nextCampaigns,
    };
  }, []);

  const loadData = useCallback(async () => {
    try {
      const {
        nextUser,
        nextConfig,
        nextDeposits,
        nextWithdrawals,
        nextCampaigns,
      } = await fetchDashboardState();
      setUser(nextUser);
      if (nextUser) {
        hydrateUserForms(nextUser);
      }
      if (nextConfig) {
        setConfig(nextConfig);
      }
      setDeposits(nextDeposits);
      setWithdrawals(nextWithdrawals);
      setCampaigns(nextCampaigns);
    } catch {
      setBanner({
        type: "error",
        text: "Could not reach backend API. Verify database connectivity.",
      });
    } finally {
      setLoading(false);
    }
  }, [fetchDashboardState, hydrateUserForms]);

  useEffect(() => {
    let active = true;
    const searchParams =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search)
        : null;
    const authErrCode = searchParams?.get("authError") ?? null;
    const idleReason = searchParams?.get("reason") ?? null;

    fetchDashboardState()
      .then(
        ({
          nextUser,
          nextConfig,
          nextDeposits,
          nextWithdrawals,
          nextCampaigns,
        }) => {
          if (!active) return;
          setUser(nextUser);
          if (nextUser) {
            hydrateUserForms(nextUser);
          }
          if (nextConfig) {
            setConfig(nextConfig);
          }
          setDeposits(nextDeposits);
          setWithdrawals(nextWithdrawals);
          setCampaigns(nextCampaigns);
          if (authErrCode) {
            setBanner({
              type: "error",
              text:
                AUTH_ERROR_MESSAGES[authErrCode] ??
                "Google authentication failed.",
            });
          } else if (idleReason === "idle_logout" && !nextUser) {
            setBanner({
              type: "error",
              text: "You were logged out due to 5 minutes of inactivity.",
            });
          }
        }
      )
      .catch(() => {
        if (!active) return;
        setBanner({
          type: "error",
          text: "Could not reach backend API. Verify database connectivity.",
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [fetchDashboardState, hydrateUserForms]);

  useEffect(() => {
    if (
      onbOtpCooldown <= 0 &&
      onbOtpRemainingSec <= 0 &&
      depositOtpCooldown <= 0 &&
      withdrawOtpCooldown <= 0
    ) {
      return;
    }
    const timer = setInterval(() => {
      setOnbOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      setDepositOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      setWithdrawOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      if (onbOtpExpiresAt !== null) {
        const remaining = Math.max(
          0,
          Math.ceil((onbOtpExpiresAt - Date.now()) / 1000)
        );
        setOnbOtpRemainingSec(remaining);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [
    onbOtpCooldown,
    onbOtpRemainingSec,
    onbOtpExpiresAt,
    depositOtpCooldown,
    withdrawOtpCooldown,
  ]);

  useEffect(() => {
    if (!user || activeTab !== "promote") {
      return;
    }
    const trimmed = targetUrl.trim();
    let isValidHttpsPostUrl = false;
    try {
      const parsed = new URL(trimmed);
      const hasPath = parsed.pathname.replace(/\/+$/, "").length > 0;
      const hasQuery = parsed.search.length > 1;
      isValidHttpsPostUrl =
        parsed.protocol === "https:" && (hasPath || hasQuery);
    } catch {
      isValidHttpsPostUrl = false;
    }

    if (!isValidHttpsPostUrl) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setPreviewFetching(true);
      try {
        const res = await fetch("/api/campaigns/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: trimmed }),
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) {
          return;
        }
        const data = (await res.json()) as {
          previewImageUrl?: string | null;
          previewTitle?: string | null;
        };
        if (controller.signal.aborted) return;
        setPreviewTitle(data.previewTitle ?? "");
        if (!manualPreviewImage) {
          setPreviewImageUrl(data.previewImageUrl ?? "");
        }
      } catch {
        // Ignore abort or network failures; creator can still enter optional image URL manually.
      } finally {
        if (!controller.signal.aborted) {
          setPreviewFetching(false);
        }
      }
    }, 450);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [targetUrl, activeTab, user, manualPreviewImage]);

  const safeReward = Math.max(0, Number.isFinite(rewardTokens) ? rewardTokens : 0);
  const safeTasks = Math.max(0, Number.isFinite(totalTasks) ? totalTasks : 0);
  const campaignBreakdown = calculateCampaignFee(safeReward * safeTasks);
  const basePool = campaignBreakdown.rewardPool;
  const estimatedFee = campaignBreakdown.platformFee;
  const estimatedLock = campaignBreakdown.totalLocked;
  const isCampaignFeeCapped = campaignBreakdown.isCapped;
  const remainingAfterLock = (user?.availableTokens ?? 0) - estimatedLock;
  const availableBdt = (
    (user?.availableTokens ?? 0) * config.tokenToBdtRate
  ).toFixed(2);
  const safeWithdrawTokens = Math.max(
    0,
    Number.isFinite(withdrawTokens) ? Math.trunc(withdrawTokens) : 0
  );
  const withdrawalBreakdown = calculateWithdrawalBreakdown(
    safeWithdrawTokens,
    config.tokenToBdtRate
  );
  const estimatedDepositTokens = Math.round(
    Math.max(0, depositBdt) / config.tokenToBdtRate
  );

  async function handleCopyMerchant() {
    try {
      await navigator.clipboard.writeText(config.bkashMerchantNumber);
      setCopiedMerchant(true);
      setTimeout(() => setCopiedMerchant(false), 2000);
    } catch {
      setBanner({
        type: "error",
        text: "Clipboard access denied. Copy the number manually.",
      });
    }
  }

  async function handleOnboardingSubmit(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setOnbOtpError(null);
    const needsRegisterOtp =
      !user?.hasAcceptedLatestTerms || user?.registerOtpVerified === false;
    setSubmitting("onboarding");
    try {
      const res = await fetch("/api/profile/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: onbDisplayName,
          avatarUrl: onbAvatarUrl,
          phone: onbPhone,
          bkashNumber: sameAsPhone ? onbPhone : onbBkash,
          socialHandles: onbHandles,
          termsVersion: riskDisclosure.version,
          acknowledgePlatformRisk,
          acknowledgeTokenRules,
          ...(needsRegisterOtp ? { otpCode: onbOtpCode } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        if (
          needsRegisterOtp &&
          typeof detail === "string" &&
          /otp|code|expired|attempt/i.test(detail)
        ) {
          setOnbOtpError(detail);
        }
        setBanner({
          type: "error",
          text: detail || "Could not complete profile onboarding",
        });
        return;
      }
      setUser(data.user);
      setOnbOtpCode("");
      setOnbOtpSentEmail(null);
      setOnbOtpError(null);
      setOnbOtpExpiresAt(null);
      setOnbOtpRemainingSec(0);
      hydrateUserForms(data.user);
      setBanner({
        type: "success",
        text: `Profile saved & account activated! Risk disclosure (${riskDisclosure.version}) recorded.`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleUpdateProfile(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("profile-update");
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: editDisplayName,
          avatarUrl: editAvatarUrl,
          bkashNumber: editBkash,
          socialHandles: editHandles,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Could not update profile",
        });
        return;
      }
      setUser(data.user);
      if (data.user.bkashNumber) {
        setSenderBkash(data.user.bkashNumber);
        setBkashPhone(data.user.bkashNumber);
      }
      setProfileModalOpen(false);
      setBanner({
        type: "success",
        text: "Profile settings updated.",
      });
    } finally {
      setSubmitting(null);
    }
  }

  const handleIdleLogout = useCallback(async () => {
    clearIdleSessionStorage();
    setUser(null);
    setDeposits([]);
    setWithdrawals([]);
    setOpenClaimId(null);
    setProfileModalOpen(false);
    setBanner({
      type: "error",
      text: "You were logged out due to 5 minutes of inactivity.",
    });
    await loadData();
  }, [loadData]);

  async function handleLogout() {
    setBanner(null);
    setSubmitting("logout");
    try {
      clearIdleSessionStorage();
      await fetch("/api/auth/logout", { method: "POST" });
      setUser(null);
      setDeposits([]);
      setWithdrawals([]);
      setOpenClaimId(null);
      setProfileModalOpen(false);
      setBanner({ type: "success", text: "Signed out." });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleSendOtp(purpose: OtpPurpose) {
    setBanner(null);
    if (purpose === "REGISTER") {
      setOnbOtpError(null);
    }
    setSubmitting(`otp:${purpose}`);
    try {
      const res = await fetch("/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purpose }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (typeof data.retryAfterSeconds === "number") {
          if (purpose === "REGISTER") {
            setOnbOtpCooldown(data.retryAfterSeconds);
          } else if (purpose === "DEPOSIT") {
            setDepositOtpCooldown(data.retryAfterSeconds);
          } else {
            setWithdrawOtpCooldown(data.retryAfterSeconds);
          }
        }
        if (purpose === "REGISTER") {
          setOnbOtpError(data.error || "Failed to send OTP");
        }
        setBanner({
          type: "error",
          text: data.error || "Failed to send OTP",
        });
        return;
      }

      const cooldown = Number(data.cooldownSeconds ?? 60);
      if (purpose === "REGISTER") {
        const expiresInSeconds = Number(data.expiresInSeconds ?? 300);
        setOnbOtpCooldown(cooldown);
        setOnbOtpSentEmail(data.email ?? user?.email ?? null);
        setOnbOtpExpiresAt(Date.now() + expiresInSeconds * 1000);
        setOnbOtpRemainingSec(expiresInSeconds);
      } else if (purpose === "DEPOSIT") {
        setDepositOtpCooldown(cooldown);
      } else {
        setWithdrawOtpCooldown(cooldown);
      }

      setBanner({
        type: "success",
        text: `6-digit OTP sent to ${data.email}. Valid for 5 minutes.`,
      });
    } finally {
      setSubmitting(null);
    }
  }

  async function handleScreenshotSelect(file: File | null) {
    if (!file) return;
    setBanner(null);
    setCompressingScreenshot(true);
    try {
      const compressedDataUrl = await compressScreenshotToDataUrl(file);
      setPreviewImageUrl(compressedDataUrl);
      setManualPreviewImage(true);
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Could not process screenshot file.",
      });
    } finally {
      setCompressingScreenshot(false);
    }
  }

  async function handleCreateCampaign(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("campaign");
    try {
      const detectedPlatform = detectPlatformFromUrl(targetUrl);
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          creatorHandle,
          platform: detectedPlatform,
          actionType,
          targetUrl,
          description,
          previewImageUrl: previewImageUrl.trim() || undefined,
          previewTitle: previewTitle.trim() || undefined,
          rewardTokens,
          totalTasks,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Campaign creation failed",
        });
        return;
      }
      setTargetUrl("");
      setDescription("");
      setPreviewImageUrl("");
      setPreviewTitle("");
      setManualPreviewImage(false);
      setBanner({
        type: "success",
        text: `Campaign created (${data.campaign.platform} • ${data.campaign.actionType}). Locked ${data.campaign.lockedTokens} tokens.`,
      });
      await loadData();
      setActiveTab("earn");
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCreateDeposit(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("deposit");
    try {
      const res = await fetch("/api/deposits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          senderBkash,
          bkashTrxId: depositTrxId,
          bdtAmount: depositBdt,
          otpCode: depositOtpCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Deposit submission failed",
        });
        return;
      }
      setDepositTrxId("");
      setDepositOtpCode("");
      setHistoryTab("deposits");
      setBanner({
        type: "success",
        text: `Deposit request submitted (TrxID ${data.deposit.bkashTrxId}) for ${data.deposit.tokensRequested} tokens.`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCreateWithdrawal(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("withdrawal");
    try {
      const res = await fetch("/api/withdrawals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          bkashPhone,
          tokensRequested: withdrawTokens,
          otpCode: withdrawOtpCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Withdrawal request failed",
        });
        return;
      }
      setWithdrawOtpCode("");
      setHistoryTab("withdrawals");
      setBanner({
        type: "success",
        text: `bKash withdrawal queued (${data.withdrawal.bdtAmount} BDT net payout to ${data.withdrawal.bkashPhone}; ${data.withdrawal.feeTokens ?? WITHDRAWAL_FLAT_FEE_TOKENS} token fee applied).`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  function handleToggleClaimDrawer(campaignId: string) {
    if (openClaimId === campaignId) {
      setOpenClaimId(null);
      return;
    }
    setOpenClaimId(campaignId);
    const defaultHandle = getDefaultSocialHandle(user?.socialHandles ?? null);
    if (defaultHandle) {
      setClaimInputs((prev) => {
        const existing = prev[campaignId];
        if (existing?.socialHandle) return prev;
        return {
          ...prev,
          [campaignId]: {
            socialHandle: defaultHandle,
            proofUrl: existing?.proofUrl ?? "",
          },
        };
      });
    }
  }

  async function handleCompleteTask(e: FormEvent, campaignId: string) {
    e.preventDefault();
    setBanner(null);
    const inputs = claimInputs[campaignId] ?? {
      socialHandle: "",
      proofUrl: "",
    };
    setSubmitting(`claim:${campaignId}`);
    try {
      const res = await fetch("/api/tasks/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId,
          socialHandle: inputs.socialHandle,
          proofUrl: inputs.proofUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Task claim failed",
        });
        return;
      }
      setClaimInputs((prev) => {
        const copy = { ...prev };
        delete copy[campaignId];
        return copy;
      });
      setOpenClaimId(null);
      setBanner({
        type: "success",
        text: `Task verified! New balance: ${data.availableTokens.toLocaleString()} tokens.`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  const isActivated = Boolean(
    user?.profileCompleted && user?.hasAcceptedLatestTerms
  );
  const needsRegisterOtp = Boolean(
    user && (!user.hasAcceptedLatestTerms || user.registerOtpVerified === false)
  );
  const activeTaskCount = campaigns.filter(
    (c) => c.status === "ACTIVE" && c.completedTasks < c.totalTasks
  ).length;
  const headerName = user?.displayName || user?.name || user?.email || "User";

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {user && <IdleLogoutGuard onIdleLogout={handleIdleLogout} />}
      {/* Top Navigation Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-xs font-bold text-white shadow-xs">
              ST
            </div>
            <div>
              <span className="block text-sm font-bold tracking-tight text-slate-900">
                Social Token Hub
              </span>
              <span className="hidden text-[11px] text-slate-500 sm:block">
                Creator Engagement &amp; bKash Settlement
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href="/terms"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              Terms ({riskDisclosure.version})
            </Link>
            <Link
              href="/privacy"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              Privacy
            </Link>

            {user?.role === "ADMIN" && (
              <Link
                href="/admin"
                className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
              >
                Admin Panel
              </Link>
            )}

            {user ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (isActivated) setProfileModalOpen(true);
                  }}
                  title={isActivated ? "Edit profile settings" : user.email}
                  className="flex items-center gap-2 rounded-full border border-slate-200/80 bg-slate-50 py-1 pl-1.5 pr-3 text-xs transition hover:border-slate-300 hover:bg-slate-100"
                >
                  <AvatarPreview
                    src={user.avatarUrl}
                    fallback={headerName}
                    sizeClass="h-6 w-6 text-[11px]"
                  />
                  <span className="hidden max-w-[160px] truncate font-semibold text-slate-700 sm:inline">
                    {headerName}
                  </span>
                  {isActivated && (
                    <span className="text-[10px] font-medium text-indigo-600">
                      Edit
                    </span>
                  )}
                  {user.isSuspended && (
                    <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                      Suspended
                    </span>
                  )}
                </button>

                <div className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700">
                  {user.availableTokens.toLocaleString()} tokens
                  <span className="mx-1.5 text-emerald-300">·</span>
                  <span>৳{availableBdt}</span>
                </div>

                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={submitting === "logout"}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  Sign Out
                </button>
              </>
            ) : (
              !loading && (
                <a
                  href="/api/auth/google"
                  className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
                >
                  Sign In
                </a>
              )
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-8 px-4 py-8 sm:px-6 lg:px-8">
        {banner && (
          <div
            role="status"
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-xs ${
              banner.type === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-xs font-semibold opacity-70 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Loading Skeleton */}
        {loading && (
          <div className="space-y-6">
            <div className="h-12 w-full max-w-md animate-pulse rounded-xl bg-slate-200/70" />
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="h-52 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
              <div className="h-52 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
            </div>
          </div>
        )}

        {/* Unauthenticated Landing Hero Card */}
        {!user && !loading && (
          <section className="mx-auto mt-6 max-w-xl rounded-2xl border border-slate-200/80 bg-white p-6 text-center shadow-xs sm:mt-16 sm:p-10">
            <span className="inline-flex items-center rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
              Verified Creator Marketplace
            </span>
            <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Earn Tokens for Social Engagement. Settle via bKash.
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              Launch verified follow, like, and comment campaigns or complete
              tasks for instant token rewards secured by Gmail OTP and an
              immutable ledger.
            </p>

            <div className="mt-6 grid grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs">
                <span className="font-bold text-indigo-600">1.</span>{" "}
                <span className="font-semibold text-slate-800">
                  Sign in with Google
                </span>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs">
                <span className="font-bold text-emerald-600">2.</span>{" "}
                <span className="font-semibold text-slate-800">
                  Complete or Post Tasks
                </span>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs">
                <span className="font-bold text-pink-600">3.</span>{" "}
                <span className="font-semibold text-slate-800">
                  Instant bKash Settlement
                </span>
              </div>
            </div>

            <div className="mt-8 flex flex-col items-center gap-3">
              <a
                href="/api/auth/google"
                className="inline-flex w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-6 py-3.5 text-sm font-semibold text-slate-900 shadow-xs transition hover:border-slate-400 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 sm:w-auto"
              >
                <svg
                  className="h-5 w-5"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                Continue with Google
              </a>
              <p className="text-xs text-slate-500">
                Requires completing your profile and accepting our{" "}
                <Link
                  href="/terms"
                  className="font-medium text-indigo-600 underline hover:text-indigo-500"
                >
                  Terms &amp; Risk Disclosure ({riskDisclosure.version})
                </Link>{" "}
                and{" "}
                <Link
                  href="/privacy"
                  className="font-medium text-indigo-600 underline hover:text-indigo-500"
                >
                  Privacy Policy
                </Link>
                .
              </p>
            </div>
          </section>
        )}

        {/* Complete Your Profile & Risk Consent Onboarding Card */}
        {user && !loading && !isActivated && (
          <section className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-5">
              <div>
                <span className="inline-flex items-center rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
                  Step 2 of 2 · Complete Your Profile
                </span>
                <h1 className="mt-3 text-xl font-bold text-slate-900 sm:text-2xl">
                  Set Up Your Creator &amp; Payout Profile
                </h1>
                <p className="mt-1 text-xs text-slate-500">
                  Complete your profile, link at least one social handle, and
                  accept the risk disclosure to activate your account.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Link
                  href="/privacy"
                  className="text-xs font-semibold text-indigo-600 underline hover:text-indigo-500"
                >
                  Privacy Policy
                </Link>
                <Link
                  href="/terms"
                  className="text-xs font-semibold text-indigo-600 underline hover:text-indigo-500"
                >
                  Full Terms
                </Link>
              </div>
            </div>

            <form
              onSubmit={handleOnboardingSubmit}
              className="mt-6 space-y-6"
            >
              {/* Identity Header */}
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 sm:p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <AvatarPreview
                    src={onbAvatarUrl || user.avatarUrl}
                    fallback={onbDisplayName || user.name || user.email}
                    sizeClass="h-16 w-16 text-lg"
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-bold text-slate-900">
                        {user.name || "Google Account"}
                      </p>
                      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                        Verified via Google
                      </span>
                    </div>
                    <input
                      type="email"
                      readOnly
                      value={user.email}
                      className="w-full cursor-not-allowed rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="mt-4">
                  <label className="block text-xs font-semibold text-slate-700">
                    Profile Photo URL (optional, defaults to Google photo)
                  </label>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={onbAvatarUrl}
                    onChange={(e) => setOnbAvatarUrl(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>

              {/* Account & Payout Section */}
              <div className="space-y-4">
                <h2 className="text-sm font-bold text-slate-900">
                  Account &amp; bKash Payout Details
                </h2>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Display Name (shown on marketplace)
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={40}
                    placeholder="e.g. Sakeb Rahman"
                    value={onbDisplayName}
                    onChange={(e) => setOnbDisplayName(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Phone Number (BD Mobile)
                    </label>
                    <input
                      type="tel"
                      required
                      placeholder="01712345678"
                      value={onbPhone}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOnbPhone(val);
                        if (sameAsPhone) {
                          setOnbBkash(val);
                        }
                      }}
                      className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-xs font-semibold text-slate-700">
                        bKash Account Number
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-indigo-600">
                        <input
                          type="checkbox"
                          checked={sameAsPhone}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSameAsPhone(checked);
                            if (checked) {
                              setOnbBkash(onbPhone);
                            }
                          }}
                          className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600"
                        />
                        Same as phone number
                      </label>
                    </div>
                    <input
                      type="tel"
                      required
                      readOnly={sameAsPhone}
                      placeholder="01712345678"
                      value={sameAsPhone ? onbPhone : onbBkash}
                      onChange={(e) => setOnbBkash(e.target.value)}
                      className={`mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 ${
                        sameAsPhone ? "bg-slate-100 text-slate-600" : "bg-white"
                      }`}
                    />
                  </div>
                </div>
              </div>

              {/* Social Handles Grid (2 columns) */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900">
                    Social Handles
                  </h2>
                  <span className="text-xs font-medium text-slate-500">
                    At least 1 handle required for task verification
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {SOCIAL_PLATFORMS.map((platform) => (
                    <div key={platform.key}>
                      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                        <span className="inline-flex h-5 w-6 items-center justify-center rounded bg-slate-100 text-[10px] font-bold text-slate-700">
                          {platform.tag}
                        </span>
                        {platform.label}
                      </label>
                      <input
                        type="text"
                        maxLength={120}
                        placeholder={platform.placeholder}
                        value={onbHandles[platform.key] ?? ""}
                        onChange={(e) =>
                          setOnbHandles((prev) => ({
                            ...prev,
                            [platform.key]: e.target.value,
                          }))
                        }
                        className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Risk Disclosure & Activation */}
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  {riskDisclosure.sections.map((section) => (
                    <div
                      key={section.id}
                      className="rounded-xl border border-slate-200/80 bg-slate-50 p-3.5 text-xs"
                    >
                      <p className="font-bold text-slate-900">
                        {section.title}
                      </p>
                      <p className="mt-1 leading-relaxed text-slate-600">
                        {section.summary}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-slate-700">
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <input
                      type="checkbox"
                      required
                      checked={acknowledgePlatformRisk}
                      onChange={(e) =>
                        setAcknowledgePlatformRisk(e.target.checked)
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-600"
                    />
                    <span>{riskDisclosure.checkboxes.acknowledgeRiskLabel}</span>
                  </label>

                  <label className="flex cursor-pointer items-start gap-2.5">
                    <input
                      type="checkbox"
                      required
                      checked={acknowledgeTokenRules}
                      onChange={(e) =>
                        setAcknowledgeTokenRules(e.target.checked)
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-600"
                    />
                    <span>{riskDisclosure.checkboxes.acceptTermsLabel}</span>
                  </label>
                </div>

                {needsRegisterOtp && (
                  <div className="rounded-xl border border-slate-200/80 bg-white p-4">
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-xs font-semibold text-slate-700">
                        Gmail 6-Digit OTP
                      </label>
                      <button
                        type="button"
                        disabled={
                          user.isSuspended ||
                          onbOtpCooldown > 0 ||
                          submitting === "otp:REGISTER"
                        }
                        onClick={() => handleSendOtp("REGISTER")}
                        className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 disabled:cursor-not-allowed disabled:text-slate-400"
                      >
                        {submitting === "otp:REGISTER"
                          ? "Sending..."
                          : onbOtpCooldown > 0
                            ? `Resend in ${onbOtpCooldown}s`
                            : onbOtpSentEmail
                              ? "Resend OTP to Gmail"
                              : "Send OTP to Gmail"}
                      </button>
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      minLength={6}
                      maxLength={6}
                      pattern="\d{6}"
                      placeholder="123456"
                      value={onbOtpCode}
                      onChange={(e) => {
                        setOnbOtpCode(e.target.value);
                        if (onbOtpError) setOnbOtpError(null);
                      }}
                      className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm tracking-widest text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />
                    {onbOtpError ? (
                      <p className="mt-1.5 text-[11px] font-medium text-rose-600">
                        {onbOtpError}
                      </p>
                    ) : onbOtpSentEmail && onbOtpRemainingSec > 0 ? (
                      <p className="mt-1.5 text-[11px] font-medium text-emerald-700">
                        OTP sent to {onbOtpSentEmail}. Expires in{" "}
                        {onbOtpRemainingSec}s.
                      </p>
                    ) : onbOtpSentEmail && onbOtpRemainingSec === 0 ? (
                      <p className="mt-1.5 text-[11px] font-medium text-rose-600">
                        OTP expired. Request a new code to your Gmail.
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[11px] text-slate-500">
                        We will email a single-use 6-digit verification code to{" "}
                        <span className="font-medium text-slate-700">
                          {user.email}
                        </span>
                        .
                      </p>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting === "onboarding"}
                  className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:opacity-50"
                >
                  {submitting === "onboarding"
                    ? "Saving Profile & Activating..."
                    : `Save Profile & Activate Account${config.signupBonusTokens > 0 ? ` (+${config.signupBonusTokens} bonus tokens)` : ""}`}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Activated Workspace with Segmented Tab Bar */}
        {user && !loading && isActivated && (
          <div className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div
                role="tablist"
                aria-label="Workspace sections"
                className="inline-flex w-full flex-wrap gap-1 rounded-xl border border-slate-200/80 bg-white p-1.5 shadow-xs sm:w-auto"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "earn"}
                  onClick={() => setActiveTab("earn")}
                  className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
                    activeTab === "earn"
                      ? "bg-emerald-600 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  Earn Tokens · Active Tasks ({activeTaskCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "promote"}
                  onClick={() => setActiveTab("promote")}
                  className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
                    activeTab === "promote"
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  Launch Campaign · Promote
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "wallet"}
                  onClick={() => setActiveTab("wallet")}
                  className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
                    activeTab === "wallet"
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  Wallet &amp; bKash · Deposits &amp; Payouts
                </button>
              </div>
            </div>

            {/* TAB 1: EARN TOKENS (ACTIVE TASKS) */}
            {activeTab === "earn" && (
              <section className="space-y-4">
                {campaigns.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
                    <p className="text-sm font-medium text-slate-600">
                      No campaigns available right now.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab("promote")}
                      className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700"
                    >
                      Launch the First Campaign
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                    {campaigns.map((c) => {
                      const progressPct = Math.min(
                        100,
                        Math.round(
                          (c.completedTasks / Math.max(1, c.totalTasks)) * 100
                        )
                      );
                      const canClaim =
                        !user.isSuspended &&
                        c.status === "ACTIVE" &&
                        c.completedTasks < c.totalTasks &&
                        !c.isOwner &&
                        !c.hasClaimed;
                      const isDrawerOpen = openClaimId === c.id;
                      const claimValue = claimInputs[c.id] ?? {
                        socialHandle: "",
                        proofUrl: "",
                      };
                      const maskedHandle = c.creatorHandle
                        ? maskHandleForPrivacy(c.creatorHandle)
                        : c.buyerPhoneMasked || "@cr****or";
                      const cleanTitle = sanitizePreviewTitleForDisplay(
                        c.previewTitle
                      );
                      const avatarInitial =
                        maskedHandle
                          .replace(/^@/, "")
                          .trim()
                          .slice(0, 1)
                          .toUpperCase() || "C";
                      const platformKey = c.platform || "SOCIAL";
                      const platformLabel =
                        PLATFORM_LABELS[platformKey] ?? "Social";

                      return (
                        <article
                          key={c.id}
                          className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs transition hover:border-slate-300"
                        >
                          <div className="space-y-4 p-6 pb-4">
                            {/* Post Header */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex min-w-0 items-center gap-3">
                                <span
                                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold shadow-2xs ${
                                    PLATFORM_AVATAR_STYLES[platformKey] ??
                                    PLATFORM_AVATAR_STYLES.SOCIAL
                                  }`}
                                >
                                  {avatarInitial}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate text-sm font-bold text-slate-900">
                                      {maskedHandle}
                                    </span>
                                    <span
                                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${
                                        PLATFORM_BADGE_STYLES[platformKey] ??
                                        PLATFORM_BADGE_STYLES.SOCIAL
                                      }`}
                                    >
                                      {platformLabel}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                    <span>{c.status}</span>
                                    {c.isOwner && (
                                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                                        Your Campaign
                                      </span>
                                    )}
                                    {c.hasClaimed && (
                                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                        Claimed
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <span className="shrink-0 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                                +{c.rewardTokens} Tokens
                              </span>
                            </div>

                            {/* Post Body & Task Instructions */}
                            <div className="space-y-2.5">
                              {cleanTitle && (
                                <p className="line-clamp-2 text-sm font-semibold leading-snug text-slate-900">
                                  {cleanTitle}
                                </p>
                              )}
                              {c.description && (
                                <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-700">
                                  <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                    Task Instructions
                                  </p>
                                  <p>{c.description}</p>
                                </div>
                              )}
                            </div>

                            {/* Blurred Post Media Preview */}
                            <SocialPostMediaPreview
                              platform={platformKey}
                              previewImageUrl={c.previewImageUrl}
                              previewTitle={cleanTitle}
                              isImageBroken={Boolean(
                                c.previewImageUrl &&
                                  failedPreviewUrls[c.previewImageUrl]
                              )}
                              onImageError={() => {
                                if (!c.previewImageUrl) return;
                                const failedUrl = c.previewImageUrl;
                                setFailedPreviewUrls((prev) => ({
                                  ...prev,
                                  [failedUrl]: true,
                                }));
                              }}
                              isPeeked={Boolean(peekedCards[c.id])}
                              onTogglePeek={() =>
                                setPeekedCards((prev) => ({
                                  ...prev,
                                  [c.id]: !prev[c.id],
                                }))
                              }
                            />
                          </div>

                          {/* Social Action Bar, Progress & Claim Drawer */}
                          <div className="space-y-3 border-t border-slate-100 bg-slate-50/50 px-6 py-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span
                                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ring-1 ring-inset ${ACTION_BADGE_STYLES[c.actionType]}`}
                              >
                                <ActionIcon
                                  type={c.actionType}
                                  className="h-3.5 w-3.5"
                                />
                                {ACTION_CTA_LABELS[c.actionType]}
                              </span>
                              <span className="font-semibold text-slate-700">
                                {c.completedTasks} / {c.totalTasks} tasks
                              </span>
                            </div>

                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                              <div
                                className="h-full rounded-full bg-emerald-500 transition-all"
                                style={{ width: `${progressPct}%` }}
                              />
                            </div>

                            {canClaim ? (
                              <div className="space-y-3 pt-1">
                                <div className="grid grid-cols-2 gap-2.5">
                                  <a
                                    href={c.targetUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center justify-center rounded-xl border border-indigo-200 bg-white px-3 py-2.5 text-xs font-semibold text-indigo-700 shadow-2xs transition hover:bg-indigo-50"
                                  >
                                    Open Post ↗
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleToggleClaimDrawer(c.id)
                                    }
                                    className={`rounded-xl px-3 py-2.5 text-xs font-semibold transition ${
                                      isDrawerOpen
                                        ? "border border-slate-200 bg-slate-200 text-slate-700 hover:bg-slate-300"
                                        : "bg-emerald-600 text-white shadow-xs hover:bg-emerald-700"
                                    }`}
                                  >
                                    {isDrawerOpen
                                      ? "Cancel"
                                      : "Submit Proof"}
                                  </button>
                                </div>

                                {isDrawerOpen && (
                                  <form
                                    onSubmit={(e) =>
                                      handleCompleteTask(e, c.id)
                                    }
                                    className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"
                                  >
                                    <div>
                                      <label className="block text-[11px] font-semibold text-slate-700">
                                        Your Social Handle
                                      </label>
                                      <input
                                        type="text"
                                        required
                                        minLength={2}
                                        placeholder="@your_handle"
                                        value={claimValue.socialHandle}
                                        onChange={(e) =>
                                          setClaimInputs((prev) => ({
                                            ...prev,
                                            [c.id]: {
                                              ...claimValue,
                                              socialHandle: e.target.value,
                                            },
                                          }))
                                        }
                                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[11px] font-semibold text-slate-700">
                                        Proof Screenshot / Action URL
                                      </label>
                                      <input
                                        type="url"
                                        required
                                        placeholder="https://..."
                                        value={claimValue.proofUrl}
                                        onChange={(e) =>
                                          setClaimInputs((prev) => ({
                                            ...prev,
                                            [c.id]: {
                                              ...claimValue,
                                              proofUrl: e.target.value,
                                            },
                                          }))
                                        }
                                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                                      />
                                    </div>
                                    <button
                                      type="submit"
                                      disabled={submitting === `claim:${c.id}`}
                                      className="w-full rounded-lg bg-emerald-600 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                                    >
                                      {submitting === `claim:${c.id}`
                                        ? "Verifying..."
                                        : `Submit Proof & Earn +${c.rewardTokens} Tokens`}
                                    </button>
                                  </form>
                                )}
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-500">
                                <span>
                                  {c.isOwner
                                    ? "You created this campaign"
                                    : c.hasClaimed
                                      ? "Reward already credited"
                                      : user.isSuspended
                                        ? "Account suspended"
                                        : "Campaign completed"}
                                </span>
                                <a
                                  href={c.targetUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-semibold text-indigo-600 hover:underline"
                                >
                                  Open Post ↗
                                </a>
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* TAB 2: LAUNCH CAMPAIGN (PROMOTE) */}
            {activeTab === "promote" && (
              <section className="mx-auto grid max-w-4xl grid-cols-1 gap-8 lg:grid-cols-5">
                <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8 lg:col-span-3">
                  <h2 className="text-lg font-bold text-slate-900">
                    Launch a Promotion Campaign
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Tokens are locked upfront in an atomic transaction and paid
                    out per verified completion.
                  </p>

                  <form
                    onSubmit={handleCreateCampaign}
                    className="mt-6 space-y-6"
                  >
                    {/* Step 1: Your Social Media Handle */}
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-slate-800">
                        <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-indigo-50 text-[11px] font-bold text-indigo-700">
                          1
                        </span>
                        Your Social Media Handle
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        maxLength={60}
                        placeholder="@brandpage or page name"
                        value={creatorHandle}
                        onChange={(e) => setCreatorHandle(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                      {user.socialHandles && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-[11px] text-slate-500">
                            Quick fill:
                          </span>
                          {SOCIAL_PLATFORMS.map((p) => {
                            const saved = user.socialHandles?.[p.key]?.trim();
                            if (!saved) return null;
                            return (
                              <button
                                key={p.key}
                                type="button"
                                onClick={() => setCreatorHandle(saved)}
                                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                              >
                                {p.tag}: {saved}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Step 2: Exact Post / Profile Link */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="block text-xs font-semibold text-slate-800">
                          <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-indigo-50 text-[11px] font-bold text-indigo-700">
                            2
                          </span>
                          Exact Post / Profile Link
                        </label>
                        <div className="flex items-center gap-2">
                          {previewFetching && (
                            <span className="text-[11px] font-medium text-indigo-600">
                              Fetching preview...
                            </span>
                          )}
                          {targetUrl.trim() && (
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                              {PLATFORM_LABELS[detectPlatformFromUrl(targetUrl)]}
                            </span>
                          )}
                          {targetUrl.trim().startsWith("https://") && (
                            <a
                              href={targetUrl.trim()}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[11px] font-semibold text-indigo-600 hover:underline"
                            >
                              Test Link ↗
                            </a>
                          )}
                        </div>
                      </div>
                      <input
                        type="url"
                        required
                        placeholder="https://www.instagram.com/p/... or profile link"
                        value={targetUrl}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setTargetUrl(nextVal);
                          if (!nextVal.trim()) {
                            setPreviewTitle("");
                            if (!manualPreviewImage) {
                              setPreviewImageUrl("");
                            }
                          }
                        }}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                      <div className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Upload Post Screenshot (Recommended for FB / IG)
                          </label>
                          {previewImageUrl && (
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewImageUrl("");
                                setManualPreviewImage(false);
                              }}
                              className="text-[11px] font-semibold text-rose-600 hover:underline"
                            >
                              Remove Image
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs font-semibold text-indigo-700 shadow-2xs transition hover:bg-indigo-50">
                            <span>
                              {compressingScreenshot
                                ? "Compressing..."
                                : "Choose Screenshot"}
                            </span>
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              disabled={compressingScreenshot}
                              onChange={(e) => {
                                const file = e.target.files?.[0] ?? null;
                                void handleScreenshotSelect(file);
                                e.target.value = "";
                              }}
                              className="sr-only"
                            />
                          </label>
                          <span className="text-[11px] text-slate-500">
                            {previewImageUrl.startsWith("data:image/")
                              ? "✓ Screenshot compressed & attached (blurred on feed)"
                              : "PNG, JPEG, or WEBP (max 1.5MB, auto-compressed)"}
                          </span>
                        </div>

                        {!previewImageUrl.startsWith("data:image/") && (
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600">
                              Or Paste Post Image URL (Optional)
                            </label>
                            <input
                              type="url"
                              placeholder="https://... (auto-filled when link preview is available)"
                              value={previewImageUrl}
                              onChange={(e) => {
                                const val = e.target.value;
                                setPreviewImageUrl(val);
                                setManualPreviewImage(val.trim().length > 0);
                              }}
                              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Step 3: Engagement Type Needed */}
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-slate-800">
                        <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-indigo-50 text-[11px] font-bold text-indigo-700">
                          3
                        </span>
                        Engagement Type Needed
                      </label>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {ENGAGEMENT_OPTIONS.map((opt) => (
                          <button
                            key={opt.type}
                            type="button"
                            onClick={() => setActionType(opt.type)}
                            className={`rounded-xl border p-3 text-left transition ${
                              actionType === opt.type
                                ? "border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600"
                                : "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className={
                                  actionType === opt.type
                                    ? "text-indigo-600"
                                    : "text-slate-600"
                                }
                              >
                                <ActionIcon type={opt.type} className="h-4 w-4" />
                              </span>
                              <span
                                className={`text-xs font-bold ${
                                  actionType === opt.type
                                    ? "text-indigo-700"
                                    : "text-slate-900"
                                }`}
                              >
                                {opt.label}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-slate-500">
                              {opt.hint}
                            </p>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Step 4: Clear Task Description */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-xs font-semibold text-slate-800">
                          <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-indigo-50 text-[11px] font-bold text-indigo-700">
                            4
                          </span>
                          Clear Task Description
                        </label>
                        <span
                          className={`text-[11px] font-medium ${
                            description.trim().length < 10
                              ? "text-amber-600"
                              : "text-emerald-600"
                          }`}
                        >
                          {description.length}/300 chars
                        </span>
                      </div>
                      <textarea
                        required
                        rows={3}
                        minLength={10}
                        maxLength={300}
                        placeholder="Example: Like this post and comment 1 honest sentence about our new sneakers. Do not unlike."
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>

                    {/* Step 5: Budget & Task Count */}
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-slate-800">
                        <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-indigo-50 text-[11px] font-bold text-indigo-700">
                          5
                        </span>
                        Budget &amp; Task Count
                      </label>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600">
                            Tokens per Task
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={100000}
                            required
                            value={rewardTokens}
                            onChange={(e) =>
                              setRewardTokens(Number(e.target.value))
                            }
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600">
                            Total Tasks
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={100000}
                            required
                            value={totalTasks}
                            onChange={(e) =>
                              setTotalTasks(Number(e.target.value))
                            }
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        user.isSuspended ||
                        remainingAfterLock < 0 ||
                        submitting === "campaign"
                      }
                      className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting === "campaign"
                        ? "Locking Tokens..."
                        : remainingAfterLock < 0
                          ? "Insufficient Token Balance"
                          : `Lock ${estimatedLock.toLocaleString()} Tokens & Launch`}
                    </button>
                  </form>
                </div>

                {/* Sticky Live Cost Breakdown & Post Card Preview */}
                <aside className="lg:col-span-2">
                  <div className="space-y-6 lg:sticky lg:top-24">
                    <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs">
                      <h3 className="text-sm font-bold text-slate-900">
                        Live Cost Breakdown
                      </h3>
                      <p className="mt-1 text-xs text-slate-500">
                        Calculated at {config.platformFeePercent}% of reward pool
                        (capped at{" "}
                        {(
                          config.platformFeeCapTokens ?? CAMPAIGN_FEE_CAP_TOKENS
                        ).toLocaleString()}{" "}
                        tokens max per post).
                      </p>

                      <dl className="mt-5 space-y-3 text-xs">
                        <div className="flex items-center justify-between">
                          <dt className="text-slate-600">
                            Reward Pool ({safeReward.toLocaleString()} ×{" "}
                            {safeTasks.toLocaleString()})
                          </dt>
                          <dd className="font-semibold text-slate-900">
                            {basePool.toLocaleString()} tokens
                          </dd>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <dt className="flex flex-wrap items-center gap-1.5 text-slate-600">
                            <span>Platform Fee ({config.platformFeePercent}%)</span>
                            {isCampaignFeeCapped && (
                              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                                Capped at 1,000 tokens max
                              </span>
                            )}
                          </dt>
                          <dd className="font-semibold text-slate-900">
                            {estimatedFee.toLocaleString()} tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-sm">
                          <dt className="font-bold text-slate-900">
                            Total Tokens Required
                          </dt>
                          <dd className="font-bold text-indigo-600">
                            {estimatedLock.toLocaleString()} tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                          <dt className="text-slate-600">Current Balance</dt>
                          <dd className="font-medium text-slate-800">
                            {user.availableTokens.toLocaleString()} tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between">
                          <dt className="text-slate-600">Remaining Balance</dt>
                          <dd
                            className={`font-bold ${
                              remainingAfterLock < 0
                                ? "text-rose-600"
                                : "text-emerald-600"
                            }`}
                          >
                            {remainingAfterLock.toLocaleString()} tokens
                          </dd>
                        </div>
                      </dl>

                      {remainingAfterLock < 0 && (
                        <button
                          type="button"
                          onClick={() => setActiveTab("wallet")}
                          className="mt-5 w-full rounded-xl border border-emerald-200 bg-emerald-50 py-2.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                        >
                          Top up Tokens via bKash →
                        </button>
                      )}
                    </div>

                    {/* Live Blurred Card Preview */}
                    <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
                      <div className="mb-3 flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                          Live Blurred Card Preview
                        </span>
                        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                          +{safeReward} Tokens
                        </span>
                      </div>

                      {(() => {
                        const draftPlatform = targetUrl.trim()
                          ? detectPlatformFromUrl(targetUrl)
                          : "SOCIAL";
                        const draftHandle = maskHandleForPrivacy(
                          creatorHandle.trim() || "@username"
                        );
                        const draftCleanTitle =
                          sanitizePreviewTitleForDisplay(previewTitle);
                        const draftInitial =
                          draftHandle
                            .replace(/^@/, "")
                            .slice(0, 1)
                            .toUpperCase() || "C";

                        return (
                          <div className="space-y-3">
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                                  PLATFORM_AVATAR_STYLES[draftPlatform] ??
                                  PLATFORM_AVATAR_STYLES.SOCIAL
                                }`}
                              >
                                {draftInitial}
                              </span>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-xs font-bold text-slate-900">
                                    {draftHandle}
                                  </span>
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${
                                      PLATFORM_BADGE_STYLES[draftPlatform] ??
                                      PLATFORM_BADGE_STYLES.SOCIAL
                                    }`}
                                  >
                                    {PLATFORM_LABELS[draftPlatform] ?? "Social"}
                                  </span>
                                </div>
                              </div>
                            </div>

                            {draftCleanTitle && (
                              <p className="line-clamp-2 text-xs font-semibold text-slate-900">
                                {draftCleanTitle}
                              </p>
                            )}

                            <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs text-slate-600">
                              {description.trim() ||
                                "Your clear task instructions will appear here."}
                            </div>

                            <SocialPostMediaPreview
                              platform={draftPlatform}
                              previewImageUrl={previewImageUrl}
                              previewTitle={draftCleanTitle}
                              isImageBroken={Boolean(
                                previewImageUrl &&
                                  failedPreviewUrls[previewImageUrl]
                              )}
                              onImageError={() => {
                                if (!previewImageUrl) return;
                                setFailedPreviewUrls((prev) => ({
                                  ...prev,
                                  [previewImageUrl]: true,
                                }));
                              }}
                              isPeeked={Boolean(peekedCards["draft"])}
                              onTogglePeek={() =>
                                setPeekedCards((prev) => ({
                                  ...prev,
                                  draft: !prev.draft,
                                }))
                              }
                            />

                            <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 text-[11px]">
                              <span
                                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-bold ring-1 ring-inset ${ACTION_BADGE_STYLES[actionType]}`}
                              >
                                <ActionIcon
                                  type={actionType}
                                  className="h-3 w-3"
                                />
                                {ACTION_CTA_LABELS[actionType]}
                              </span>
                              <span className="font-medium text-slate-500">
                                0 / {safeTasks} tasks
                              </span>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </aside>
              </section>
            )}

            {/* TAB 3: WALLET & BKASH */}
            {activeTab === "wallet" && (
              <div className="space-y-8">
                <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
                  {/* Left Card: Buy Tokens via bKash */}
                  <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-lg font-bold text-slate-900">
                        Buy Tokens via bKash
                      </h2>
                      <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                        Gmail OTP Required
                      </span>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                      <div>
                        <p className="text-[11px] font-medium text-emerald-800">
                          Send Money to bKash Number
                        </p>
                        <p className="mt-0.5 font-mono text-base font-bold text-emerald-950">
                          {config.bkashMerchantNumber}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleCopyMerchant}
                        className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 shadow-xs transition hover:bg-emerald-50"
                      >
                        {copiedMerchant ? "Copied!" : "Copy Number"}
                      </button>
                    </div>

                    <form
                      onSubmit={handleCreateDeposit}
                      className="mt-5 space-y-4"
                    >
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Sender bKash Number
                        </label>
                        <input
                          type="tel"
                          required
                          placeholder="01712345678"
                          value={senderBkash}
                          onChange={(e) => setSenderBkash(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            bKash TrxID
                          </label>
                          <input
                            type="text"
                            required
                            minLength={6}
                            maxLength={20}
                            placeholder="8N7A6B5C4D"
                            value={depositTrxId}
                            onChange={(e) => setDepositTrxId(e.target.value)}
                            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm uppercase text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            Amount Sent (BDT)
                          </label>
                          <input
                            type="number"
                            min={50}
                            max={50000}
                            step={1}
                            required
                            value={depositBdt}
                            onChange={(e) =>
                              setDepositBdt(Number(e.target.value))
                            }
                            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50 px-4 py-2.5 text-xs">
                        <span className="text-slate-600">
                          Tokens to Credit
                        </span>
                        <span className="font-bold text-emerald-700">
                          {estimatedDepositTokens.toLocaleString()} tokens
                        </span>
                      </div>

                      <div>
                        <div className="flex items-center justify-between">
                          <label className="block text-xs font-semibold text-slate-700">
                            Gmail 6-Digit OTP
                          </label>
                          <button
                            type="button"
                            disabled={
                              user.isSuspended ||
                              depositOtpCooldown > 0 ||
                              submitting === "otp:DEPOSIT"
                            }
                            onClick={() => handleSendOtp("DEPOSIT")}
                            className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 disabled:cursor-not-allowed disabled:text-slate-400"
                          >
                            {submitting === "otp:DEPOSIT"
                              ? "Sending..."
                              : depositOtpCooldown > 0
                                ? `Resend in ${depositOtpCooldown}s`
                                : "Send OTP to Gmail"}
                          </button>
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          required
                          minLength={6}
                          maxLength={6}
                          pattern="\d{6}"
                          placeholder="123456"
                          value={depositOtpCode}
                          onChange={(e) => setDepositOtpCode(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm tracking-widest text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={
                          user.isSuspended || submitting === "deposit"
                        }
                        className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {submitting === "deposit"
                          ? "Verifying OTP & Submitting..."
                          : "Submit bKash Deposit"}
                      </button>
                    </form>
                  </section>

                  {/* Right Card: Withdraw to bKash */}
                  <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-lg font-bold text-slate-900">
                        Withdraw to bKash
                      </h2>
                      <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
                        Minimum:{" "}
                        {(
                          config.minWithdrawalTokens ?? MIN_WITHDRAWAL_TOKENS
                        ).toLocaleString()}{" "}
                        Tokens
                      </span>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50 p-4">
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">
                          Available for Payout
                        </p>
                        <p className="mt-0.5 text-base font-bold text-slate-900">
                          {user.availableTokens.toLocaleString()} tokens{" "}
                          <span className="text-sm font-semibold text-emerald-600">
                            (৳{availableBdt} BDT)
                          </span>
                        </p>
                      </div>
                      <span className="text-xs font-medium text-slate-500">
                        1 token = {config.tokenToBdtRate} BDT · Flat{" "}
                        {config.withdrawalFeeTokens ??
                          WITHDRAWAL_FLAT_FEE_TOKENS}{" "}
                        token fee
                      </span>
                    </div>

                    <form
                      onSubmit={handleCreateWithdrawal}
                      className="mt-5 space-y-4"
                    >
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Recipient bKash Number
                        </label>
                        <input
                          type="tel"
                          required
                          placeholder="01712345678"
                          value={bkashPhone}
                          onChange={(e) => setBkashPhone(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-xs font-semibold text-slate-700">
                            Gross Tokens to Withdraw
                          </label>
                          <span className="text-[11px] font-medium text-slate-500">
                            Min: 2,000 Tokens
                          </span>
                        </div>
                        <input
                          type="number"
                          min={
                            config.minWithdrawalTokens ?? MIN_WITHDRAWAL_TOKENS
                          }
                          max={1000000}
                          step={1}
                          required
                          value={withdrawTokens}
                          onChange={(e) =>
                            setWithdrawTokens(Number(e.target.value))
                          }
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                        {!withdrawalBreakdown.meetsMinimum && (
                          <p className="mt-1 text-[11px] font-medium text-rose-600">
                            Minimum withdrawal is 2,000 tokens.
                          </p>
                        )}
                      </div>

                      <dl className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50 p-4 text-xs">
                        <div className="flex items-center justify-between">
                          <dt className="text-slate-600">
                            Gross Tokens Debited
                          </dt>
                          <dd className="font-semibold text-slate-900">
                            {withdrawalBreakdown.tokensRequested.toLocaleString()}{" "}
                            Tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between">
                          <dt className="text-slate-600">Flat Fee</dt>
                          <dd className="font-semibold text-rose-600">
                            -{withdrawalBreakdown.feeTokens} Tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between">
                          <dt className="text-slate-600">Net Payout Tokens</dt>
                          <dd className="font-semibold text-slate-900">
                            {withdrawalBreakdown.netTokens.toLocaleString()}{" "}
                            Tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-sm">
                          <dt className="font-bold text-slate-900">
                            Net BDT to Send via bKash
                          </dt>
                          <dd className="font-bold text-indigo-700">
                            ৳{withdrawalBreakdown.bdtAmount} BDT
                          </dd>
                        </div>
                      </dl>

                      <div>
                        <div className="flex items-center justify-between">
                          <label className="block text-xs font-semibold text-slate-700">
                            Gmail 6-Digit OTP
                          </label>
                          <button
                            type="button"
                            disabled={
                              user.isSuspended ||
                              withdrawOtpCooldown > 0 ||
                              submitting === "otp:WITHDRAWAL"
                            }
                            onClick={() => handleSendOtp("WITHDRAWAL")}
                            className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 disabled:cursor-not-allowed disabled:text-slate-400"
                          >
                            {submitting === "otp:WITHDRAWAL"
                              ? "Sending..."
                              : withdrawOtpCooldown > 0
                                ? `Resend in ${withdrawOtpCooldown}s`
                                : "Send OTP to Gmail"}
                          </button>
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          required
                          minLength={6}
                          maxLength={6}
                          pattern="\d{6}"
                          placeholder="123456"
                          value={withdrawOtpCode}
                          onChange={(e) => setWithdrawOtpCode(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm tracking-widest text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={
                          user.isSuspended || submitting === "withdrawal"
                        }
                        className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {submitting === "withdrawal"
                          ? "Verifying OTP & Holding..."
                          : "Request bKash Payout"}
                      </button>
                    </form>
                  </section>
                </div>

                {/* Tabbed Transaction History */}
                <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                    <h2 className="text-base font-bold text-slate-900">
                      Transaction History
                    </h2>
                    <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                      <button
                        type="button"
                        onClick={() => setHistoryTab("deposits")}
                        className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                          historyTab === "deposits"
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        Deposit History ({deposits.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryTab("withdrawals")}
                        className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                          historyTab === "withdrawals"
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        Withdrawal History ({withdrawals.length})
                      </button>
                    </div>
                  </div>

                  {historyTab === "deposits" ? (
                    deposits.length === 0 ? (
                      <p className="mt-6 rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                        No bKash deposit requests submitted yet.
                      </p>
                    ) : (
                      <div className="mt-4 overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                            <tr>
                              <th className="py-3 pr-4 font-semibold">TrxID</th>
                              <th className="py-3 pr-4 font-semibold">
                                Sender
                              </th>
                              <th className="py-3 pr-4 font-semibold">
                                Amount
                              </th>
                              <th className="py-3 pr-4 font-semibold">
                                Tokens
                              </th>
                              <th className="py-3 font-semibold">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {deposits.map((d) => (
                              <tr key={d.id}>
                                <td className="py-3.5 pr-4 font-mono font-semibold text-slate-900">
                                  {d.bkashTrxId}
                                </td>
                                <td className="py-3.5 pr-4 font-mono text-slate-600">
                                  {d.senderBkash}
                                </td>
                                <td className="py-3.5 pr-4 font-medium text-slate-900">
                                  ৳{d.bdtAmount}
                                </td>
                                <td className="py-3.5 pr-4 font-semibold text-emerald-700">
                                  +{d.tokensRequested.toLocaleString()}
                                </td>
                                <td className="py-3.5">
                                  <span
                                    className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                      d.status === "PENDING"
                                        ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-600/20"
                                        : d.status === "APPROVED"
                                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20"
                                          : "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/20"
                                    }`}
                                  >
                                    {d.status}
                                  </span>
                                  {d.adminNote && (
                                    <span className="ml-2 text-[11px] text-slate-500">
                                      {d.adminNote}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )
                  ) : withdrawals.length === 0 ? (
                    <p className="mt-6 rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                      No withdrawal requests submitted yet.
                    </p>
                  ) : (
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                          <tr>
                            <th className="py-3 pr-4 font-semibold">
                              bKash Number
                            </th>
                            <th className="py-3 pr-4 font-semibold">Gross</th>
                            <th className="py-3 pr-4 font-semibold">Fee</th>
                            <th className="py-3 pr-4 font-semibold">Net</th>
                            <th className="py-3 pr-4 font-semibold">
                              Net Payout
                            </th>
                            <th className="py-3 pr-4 font-semibold">TrxID</th>
                            <th className="py-3 font-semibold">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {withdrawals.map((w) => {
                            const gross =
                              w.tokensRequested && w.tokensRequested > 0
                                ? w.tokensRequested
                                : w.tokensAmount;
                            const fee =
                              w.tokensRequested && w.tokensRequested > 0
                                ? (w.feeTokens ?? WITHDRAWAL_FLAT_FEE_TOKENS)
                                : 0;
                            const net =
                              w.tokensRequested && w.tokensRequested > 0
                                ? (w.netTokens ?? Math.max(0, gross - fee))
                                : w.tokensAmount;

                            return (
                              <tr key={w.id}>
                                <td className="py-3.5 pr-4 font-mono font-semibold text-slate-900">
                                  {w.bkashPhone}
                                </td>
                                <td className="py-3.5 pr-4 font-medium text-slate-700">
                                  {gross.toLocaleString()}
                                </td>
                                <td className="py-3.5 pr-4 font-medium text-rose-600">
                                  {fee > 0 ? `-${fee}` : "0"}
                                </td>
                                <td className="py-3.5 pr-4 font-medium text-slate-900">
                                  {net.toLocaleString()}
                                </td>
                                <td className="py-3.5 pr-4 font-semibold text-indigo-700">
                                  ৳{w.bdtAmount} BDT
                                </td>
                                <td className="py-3.5 pr-4 font-mono text-slate-600">
                                  {w.bkashTrxId || "—"}
                                </td>
                                <td className="py-3.5">
                                  <span
                                    className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                      w.status === "PENDING"
                                        ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-600/20"
                                        : w.status === "COMPLETED"
                                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20"
                                          : "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/20"
                                    }`}
                                  >
                                    {w.status === "COMPLETED"
                                      ? "PAID"
                                      : w.status}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="border-t border-slate-200/80 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 text-xs text-slate-500 sm:px-6 lg:px-8">
          <span>Social Token Hub · Verified Creator Marketplace</span>
          <div className="flex items-center gap-5">
            <Link
              href="/terms"
              className="font-medium text-slate-600 transition hover:text-slate-900"
            >
              Terms &amp; Risk Disclosure ({riskDisclosure.version})
            </Link>
            <Link
              href="/privacy"
              className="font-medium text-slate-600 transition hover:text-slate-900"
            >
              Privacy Policy
            </Link>
          </div>
        </div>
      </footer>

      {/* Profile Settings Modal */}
      {profileModalOpen && user && isActivated && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit profile settings"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs"
        >
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl sm:p-8">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <div className="flex items-center gap-3">
                <AvatarPreview
                  src={editAvatarUrl || user.avatarUrl}
                  fallback={editDisplayName || user.email}
                  sizeClass="h-10 w-10 text-sm"
                />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Profile Settings
                  </h2>
                  <p className="text-xs text-slate-500">{user.email}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setProfileModalOpen(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleUpdateProfile} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={40}
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Avatar Image URL (https://)
                </label>
                <input
                  type="url"
                  placeholder="https://..."
                  value={editAvatarUrl}
                  onChange={(e) => setEditAvatarUrl(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  bKash Account Number
                </label>
                <input
                  type="tel"
                  required
                  placeholder="01712345678"
                  value={editBkash}
                  onChange={(e) => setEditBkash(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>

              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-700">
                  Social Handles
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {SOCIAL_PLATFORMS.map((platform) => (
                    <div key={platform.key}>
                      <label className="block text-[11px] font-medium text-slate-600">
                        {platform.label}
                      </label>
                      <input
                        type="text"
                        maxLength={120}
                        placeholder={platform.placeholder}
                        value={editHandles[platform.key] ?? ""}
                        onChange={(e) =>
                          setEditHandles((prev) => ({
                            ...prev,
                            [platform.key]: e.target.value,
                          }))
                        }
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setProfileModalOpen(false)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting === "profile-update"}
                  className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submitting === "profile-update"
                    ? "Saving..."
                    : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
