import { t } from "../i18n/i18n.js";
import type { CardViewProps, ChatViewProps, MessageViewProps } from "../chatRenderAdapter.js";
import type { CategoryNoteUpdates } from "../savedBandActions.js";
import type { ChatHandlers } from "./viewTypes.js";
import type { PlatformLink } from "../platformLinks.js";
import * as React from "react";
import { StatusBanner } from "./StatusBanner.js";
import { validateObscurityTarget } from "../../../../shared/schemas/src/contracts.js";
import type { ObscurityTarget } from "../../../../shared/schemas/src/contracts.js";
import { ObscurityTargetPicker } from "./ObscurityTargetPicker.js";
import { FeedbackReactionBar } from "./FeedbackReactionBar.js";
import {
  categoryNoteUpdates,
  editCategories,
  editNote,
  nextRatingForStarTap,
  startCategoryNoteDraft,
} from "../cardActionLogic.js";

export function getTheme(modeValue: string) {
  const isWarm = modeValue === "preference-aware";
  return {
    pageBg: "#0d0f14",
    cardBg: "#111827",
    border: "#1e2a3a",
    textPrimary: "#f0f4f8",
    textSecondary: "#8896a8",
    textTertiary: "#5a6880",
    accent: isWarm ? "#d7a870" : "#7aa7d9",
    accentDim: isWarm ? "#2d2318" : "#1c2d42",
    accentStripe: isWarm ? "#c4944a" : "#5b9bd5",
    buttonBg: "#161e2e",
    buttonBorder: "#243044",
    buttonText: "#c8d4e8",
    inputBg: "#0b0e18",
    inputBorder: "#1e2a3a",
  };
}

function ModePill({ modeValue, modeOptions, onModeChange }: { modeValue: string; modeOptions: { value: string; label: string }[]; onModeChange: (v: string) => void }) {
  return React.createElement(
    "div",
    { className: "mode-pill" },
    modeOptions.map((opt) => {
      const isActive = opt.value === modeValue;
      const activeClass = isActive
        ? modeValue === "preference-aware"
          ? "active-warm"
          : "active-fresh"
        : "";
      return React.createElement(
        "button",
        {
          key: opt.value,
          type: "button",
          className: activeClass,
          onClick: () => onModeChange(opt.value),
        },
        opt.label,
      );
    }),
  );
}

function GenreChips({ genres, textTertiary, border }: { genres: string[] | null | undefined; textTertiary: string; border: string }) {
  if (!genres?.length) return null;
  return React.createElement(
    "div",
    { style: { display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "6px" } },
    genres.map((g) =>
      React.createElement(
        "span",
        {
          key: g,
          style: {
            fontSize: "11px",
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: textTertiary,
            border: `1px solid ${border}`,
            borderRadius: "4px",
            padding: "2px 7px",
          },
        },
        g,
      ),
    ),
  );
}

function PlatformLinks({
  links,
  onOpenLink,
}: {
  links: PlatformLink[] | null | undefined;
  onOpenLink?: (url: string) => unknown;
}) {
  if (!links?.length) return null;
  return React.createElement(
    "div",
    { style: { display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "8px" } },
    links.map((link) =>
      React.createElement(
        "a",
        {
          key: link.platform,
          href: link.url,
          target: "_blank",
          rel: "noopener noreferrer",
          title: link.label,
          // target="_blank" opens nothing inside the Tauri webview — there is no
          // browser tab for it to go to. onOpenLink routes through the Tauri
          // opener plugin (or window.open outside Tauri); href stays for
          // right-click/copy-link and as a fallback if onOpenLink is absent.
          onClick: onOpenLink
            ? (event: { preventDefault: () => void }) => {
                event.preventDefault();
                onOpenLink(link.url);
              }
            : undefined,
          style: {
            fontSize: "11px",
            color: "#6b7a90",
            border: "1px solid #1e2a3a",
            borderRadius: "4px",
            padding: "2px 8px",
            textDecoration: "none",
            letterSpacing: "0.03em",
          },
        },
        link.label,
      ),
    ),
  );
}

// UI_GUIDELINES.md, "Action row policy (locked, all viewports)": tapping star
// n saves the band with rating n; tapping the active star clears it. Rating
// implies saving — an unsaved artist gets created the moment a star is
// tapped, same as the old Rate button, just with an actual value the user
// chose instead of a hardcoded 5 (#153).
function RatingStars({
  rating,
  theme,
  onRate,
}: {
  rating: number | null;
  theme: ReturnType<typeof getTheme>;
  onRate: (rating: number | null) => void;
}) {
  return React.createElement(
    "div",
    { className: "rating-stars", style: { display: "flex", alignItems: "center" } },
    [1, 2, 3, 4, 5].map((n) =>
      React.createElement(
        "button",
        {
          key: n,
          type: "button",
          className: "rating-star",
          "aria-label": rating === n ? `Clear rating, currently ${n} of 5` : `Rate ${n} of 5`,
          onClick: () => onRate(nextRatingForStarTap(rating, n)),
          style: {
            background: "transparent",
            border: "none",
            cursor: "pointer",
            padding: "2px 1px",
            fontSize: "14px",
            lineHeight: 1,
            color: rating !== null && n <= rating ? theme.accent : theme.textTertiary,
          },
        },
        rating !== null && n <= rating ? "★" : "☆",
      ),
    ),
  );
}

// The ··· overflow, behind Category/Note. UI_GUIDELINES.md: "Category shapes
// what gets recommended... the distinction from an artist group — which does
// not affect recommendations — is otherwise invisible," and a note stays
// labelled as the model's own words until the user edits it (ADR 0002).
export function CategoryNoteSheet({
  card,
  theme,
  onSave,
  onClose,
}: {
  card: CardViewProps;
  theme: ReturnType<typeof getTheme>;
  onSave: (updates: CategoryNoteUpdates) => void;
  onClose: () => void;
}) {
  // What gets sent is decided by the draft (cardActionLogic.ts), not here.
  const [draft, setDraft] = React.useState(() => startCategoryNoteDraft(card));

  const fieldLabelStyle: React.CSSProperties = {
    display: "grid",
    gap: "4px",
    fontSize: "12px",
    color: theme.textTertiary,
  };
  const fieldStyle = {
    backgroundColor: theme.inputBg,
    color: theme.textPrimary,
    border: `1px solid ${theme.inputBorder}`,
    borderRadius: "6px",
    padding: "6px 10px",
    fontSize: "13px",
    fontFamily: "inherit",
  };

  return React.createElement(
    "div",
    {
      className: "category-note-sheet",
      style: {
        marginTop: "8px",
        padding: "10px",
        border: `1px solid ${theme.border}`,
        borderRadius: "8px",
        backgroundColor: theme.pageBg,
        display: "grid",
        gap: "8px",
      },
    },
    React.createElement(
      "p",
      { style: { fontSize: "12px", color: theme.textSecondary, margin: 0, lineHeight: 1.4 } },
      "Category shapes what gets recommended next. An artist group is only for your own organizing — it does not affect recommendations.",
    ),
    React.createElement(
      "label",
      { style: fieldLabelStyle },
      "Category (comma-separated)",
      React.createElement("input", {
        type: "text",
        value: draft.categoriesText,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
          const text = event.target.value;
          setDraft((current) => editCategories(current, text));
        },
        style: fieldStyle,
      }),
    ),
    React.createElement(
      "label",
      { style: fieldLabelStyle },
      "Note",
      draft.noteIsAiSuggested
        ? React.createElement(
            "span",
            { style: { fontSize: "11px", fontStyle: "italic" } },
            "AI-suggested — stays out of future recommendations until you edit it.",
          )
        : null,
      React.createElement("textarea", {
        value: draft.note,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
          const text = event.target.value;
          setDraft((current) => editNote(current, text));
        },
        rows: 3,
        style: { ...fieldStyle, resize: "vertical" as const },
      }),
    ),
    React.createElement(
      "div",
      { style: { display: "flex", gap: "8px", justifyContent: "flex-end" } },
      React.createElement(
        "button",
        {
          type: "button",
          onClick: onClose,
          style: {
            background: "transparent",
            border: `1px solid ${theme.border}`,
            borderRadius: "6px",
            color: theme.textSecondary,
            fontSize: "12px",
            padding: "5px 12px",
            cursor: "pointer",
          },
        },
        "Cancel",
      ),
      React.createElement(
        "button",
        {
          type: "button",
          onClick: () => onSave(categoryNoteUpdates(draft)),
          style: {
            backgroundColor: theme.accent,
            color: "#0a0d14",
            border: "none",
            borderRadius: "6px",
            fontSize: "12px",
            fontWeight: 600,
            padding: "5px 12px",
            cursor: "pointer",
          },
        },
        "Save",
      ),
    ),
  );
}

function renderCardActions(
  card: CardViewProps,
  theme: ReturnType<typeof getTheme>,
  handlers: ChatHandlers,
  onToggleSheet: () => void,
) {
  const btnStyle = {
    backgroundColor: theme.buttonBg,
    color: theme.buttonText,
    border: `1px solid ${theme.buttonBorder}`,
    borderRadius: "7px",
    padding: "6px 12px",
    fontSize: "13px",
  };
  const copyBtnStyle = {
    background: "transparent",
    border: "none",
    color: theme.textTertiary,
    fontSize: "13px",
    cursor: "pointer",
    padding: "4px 6px",
  };
  const actions: React.ReactNode[] = [];
  if (card.actions?.save?.visible) {
    actions.push(
      React.createElement(
        "button",
        {
          key: "save",
          type: "button",
          className: "action-btn",
          style: btnStyle,
          // A toggle, not two states of the same write: unsaved -> saves
          // without a rating; saved -> removes it. "Saved but not yet rated"
          // stays a real state because this never implies a rating.
          onClick: () =>
            card.saved && card.savedBandId
              ? handlers.onUnsave?.(card.savedBandId, card.title)
              : handlers.onSave(card.target),
        },
        card.saved ? "Saved" : "Save",
      ),
    );
  }
  if (card.actions?.rate?.visible) {
    actions.push(
      React.createElement(RatingStars, {
        key: "rating-stars",
        rating: card.rating,
        theme,
        onRate: (rating: number | null) => handlers.onRate(card.target, rating),
      }),
    );
  }
  if (card.actions?.more?.visible) {
    actions.push(
      React.createElement(
        "button",
        {
          key: "more",
          type: "button",
          className: "action-btn",
          style: btnStyle,
          "aria-label": "Edit category and note",
          onClick: onToggleSheet,
        },
        "···",
      ),
    );
  }
  actions.push(
    React.createElement(
      "button",
      {
        key: "copy",
        type: "button",
        className: "copy-card-btn",
        style: copyBtnStyle,
        title: "Copy",
        onClick: () => handlers.onCopyCard?.(card.title, card.why),
      },
      "⎘",
    ),
  );
  return actions;
}

function RecommendationCard({ card, theme, isMobile, handlers }: { card: CardViewProps; theme: ReturnType<typeof getTheme>; isMobile: boolean; handlers: ChatHandlers }) {
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const cardStyles = {
    article: {
      backgroundColor: theme.cardBg,
      border: `1px solid ${theme.border}`,
      borderLeft: `3px solid ${theme.accentStripe}`,
      borderRadius: "8px",
      padding: "10px",
    },
    titleRow: { display: "flex", alignItems: "baseline", gap: "10px", marginBottom: "4px" },
    title: { fontSize: "15px", fontWeight: "600", color: theme.textPrimary, letterSpacing: "-0.01em" },
    savedBadge: {
      fontSize: "11px",
      color: theme.accent,
      border: `1px solid ${theme.accentDim}`,
      borderRadius: "4px",
      padding: "1px 6px",
      letterSpacing: "0.03em",
    },
    why: { fontSize: "13px", color: theme.textPrimary, fontStyle: "italic", lineHeight: "1.5", marginBottom: "6px" },
    meta: { fontSize: "13px", color: theme.textSecondary, marginBottom: "6px" },
    connection: {
      fontSize: "13px",
      color: theme.textSecondary,
      borderTop: `1px solid ${theme.border}`,
      paddingTop: "8px",
      marginBottom: "8px",
      fontStyle: "italic",
    },
    actions: { display: "flex", gap: "8px", flexWrap: isMobile ? "wrap" : "nowrap" } as React.CSSProperties,
    aiNote: { fontSize: "11px", color: theme.textTertiary, margin: "0 0 8px", lineHeight: 1.4 },
  };

  return React.createElement(
    "article",
    {
      className: "recommendation-card",
      style: cardStyles.article,
      // EU AI Act Art. 50(2): machine-readable marking of AI-generated text.
      "data-ai-generated": "true",
    },
    card.imageUrl
      ? React.createElement("img", {
          src: card.imageUrl,
          alt: card.title,
          loading: "lazy",
          style: {
            width: "100%",
            maxHeight: "160px",
            objectFit: "cover",
            borderRadius: "6px",
            marginBottom: "10px",
          },
          onError: (e: React.SyntheticEvent<HTMLImageElement>) => {
            e.currentTarget.style.display = "none";
          },
        })
      : null,
    React.createElement(
      "div",
      { style: cardStyles.titleRow },
      React.createElement("h2", { style: cardStyles.title }, card.title),
      card.saved
        ? React.createElement(
            "span",
            { style: cardStyles.savedBadge },
            card.rating ? `saved · ${card.rating}/5` : "saved",
          )
        : null,
    ),
    card.why ? React.createElement("p", { style: cardStyles.why }, card.why) : null,
    card.why ? React.createElement("p", { style: cardStyles.aiNote }, "AI-generated, not human-curated") : null,
    (card.country || card.genres?.length)
      ? React.createElement(
          "p",
          { style: cardStyles.meta },
          [card.country, card.genres?.join(", ")].filter(Boolean).join(" · "),
        )
      : null,
    React.createElement(GenreChips, {
      genres: card.genres,
      textTertiary: theme.textTertiary,
      border: theme.border,
    }),
    card.connection
      ? React.createElement("p", { style: cardStyles.connection }, card.connection)
      : React.createElement("div", { style: { marginBottom: "8px" } }),
    React.createElement(PlatformLinks, { links: card.platformLinks, onOpenLink: handlers.onOpenLink }),
    React.createElement(
      "div",
      { style: cardStyles.actions },
      renderCardActions(card, theme, handlers, () => setSheetOpen((open) => !open)),
    ),
    sheetOpen
      ? React.createElement(CategoryNoteSheet, {
          card,
          theme,
          onSave: (updates: CategoryNoteUpdates) => {
            handlers.onSaveCategoryNote?.(card.target, updates);
            setSheetOpen(false);
          },
          onClose: () => setSheetOpen(false),
        })
      : null,
  );
}

function SearchInProgress({ visible, label, awaitingApi, theme, onStop }: { visible: boolean; label: string; awaitingApi: boolean; theme: ReturnType<typeof getTheme>; onStop?: () => void }) {
  const [showSlowHint, setShowSlowHint] = React.useState(false);
  const [hovered, setHovered] = React.useState(false);

  React.useEffect(() => {
    if (!visible || !awaitingApi) {
      setShowSlowHint(false);
      return;
    }
    const timer = setTimeout(() => setShowSlowHint(true), 8000);
    return () => clearTimeout(timer);
  }, [visible, awaitingApi]);

  if (!visible) return null;
  return React.createElement(
    "div",
    {
      role: "status",
      "aria-live": "polite",
      "aria-busy": true,
      className: "search-in-progress",
      onMouseEnter: () => setHovered(true),
      onMouseLeave: () => setHovered(false),
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "6px",
        marginBottom: "10px",
        padding: "11px 14px",
        backgroundColor: theme.cardBg,
        border: `1px solid ${theme.border}`,
        borderRadius: "8px",
        fontSize: "13px",
        color: theme.textSecondary,
        lineHeight: "1.4",
      },
    },
    React.createElement(
      "div",
      { style: { display: "flex", alignItems: "center", gap: "12px" } },
      React.createElement("span", {
        className: "bandsearch-spinner",
        style: { ["--spinner-accent"]: theme.accent },
        "aria-hidden": true,
      }),
      React.createElement(
        "span",
        null,
        label,
        showSlowHint
          ? React.createElement(
              "span",
              {
                style: {
                  display: "block",
                  fontSize: "12px",
                  color: theme.textTertiary,
                  marginTop: "3px",
                },
              },
              "The server may be waking up after a period of inactivity — first requests can take up to 60 s.",
            )
          : null,
      ),
    ),
    onStop
      ? React.createElement(
          "button",
          {
            type: "button",
            onClick: onStop,
            style: {
              alignSelf: "flex-start",
              opacity: hovered ? 1 : 0,
              transition: "opacity 0.15s",
              background: "transparent",
              border: `1px solid ${theme.border}`,
              borderRadius: "4px",
              color: theme.textSecondary,
              fontSize: "11px",
              cursor: "pointer",
              padding: "3px 8px",
              marginLeft: "2px",
            },
          },
          "stop",
        )
      : null,
  );
}

/** How close to the end counts as reading the newest message. */
const FOLLOW_WITHIN_PX = 120;

/**
 * Keeps the newest message in view as the conversation grows, unless the user
 * scrolled up to read something earlier. Their own message always comes into view.
 */
function useFollowNewest(messages: MessageViewProps[] | null | undefined) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const following = React.useRef(true);
  const count = messages?.length ?? 0;
  const last = messages?.[count - 1];
  const written = last?.content?.length ?? 0;
  const own = last?.role === "user";

  React.useEffect(() => {
    const box = ref.current;
    if (box && (own || following.current)) box.scrollTop = box.scrollHeight;
  }, [count, written, own]);

  const onScroll = () => {
    const box = ref.current;
    if (box) following.current = box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_WITHIN_PX;
  };
  return { ref, onScroll };
}

function findLastAssistantWithCardsIndex(messages: MessageViewProps[] | null | undefined): number {
  if (!messages?.length) return -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && Array.isArray(m.cards) && m.cards.length > 0) return i;
  }
  return -1;
}

function getLatestAssistantCards(messages: MessageViewProps[] | null | undefined): CardViewProps[] {
  const idx = findLastAssistantWithCardsIndex(messages);
  if (idx === -1) return [];
  const m = messages![idx];
  return Array.isArray(m.cards) ? m.cards : [];
}

function DesktopResultsRail({ cards, theme, isMobile, handlers }: { cards: CardViewProps[]; theme: ReturnType<typeof getTheme>; isMobile: boolean; handlers: ChatHandlers }) {
  if (!cards?.length) return null;
  return React.createElement(
    "aside",
    {
      className: "bandsearch-results-rail",
      style: {
        borderLeft: `1px solid ${theme.border}`,
        overflowY: "auto",
        minHeight: 0,
      },
    },
    React.createElement(
      "p",
      {
        className: "bandsearch-results-rail-title",
        style: { color: theme.textTertiary },
      },
      "Latest picks",
    ),
    React.createElement(
      "div",
      { style: { display: "grid", gap: "10px" } },
      cards.map((card) =>
        React.createElement(RecommendationCard, {
          key: card.target.musicbrainzArtistId?.trim() || card.title,
          card,
          theme,
          isMobile,
          handlers,
        }),
      ),
    ),
  );
}

function EmptyState({ modeValue, textSecondary, textTertiary }: { modeValue: string; textSecondary: string; textTertiary: string }) {
  const isWarm = modeValue === "preference-aware";
  return React.createElement(
    "div",
    { style: { padding: "48px 0 24px", textAlign: "center" } },
    React.createElement(
      "p",
      { style: { fontSize: "15px", color: textSecondary, marginBottom: "6px", fontWeight: "500" } },
      isWarm ? "No saved preferences yet" : "Start with 1–3 bands you already like",
    ),
    React.createElement(
      "p",
      { style: { fontSize: "13px", color: textTertiary, maxWidth: "340px", margin: "0 auto", lineHeight: "1.6" } },
      isWarm
        ? "Save or rate a few artists to improve preference-aware recommendations."
        : "Describe bands or a genre — we'll find niche recommendations with clear connection notes.",
    ),
  );
}

function UserMessageBubble({ msg, isLastUser, isSearching, searchFailed, theme, onRetry }: {
  msg: MessageViewProps;
  isLastUser: boolean;
  isSearching: boolean;
  /** The question's search failed: Retry stays in view, since a phone has no hover. */
  searchFailed: boolean;
  theme: ReturnType<typeof getTheme>;
  onRetry?: () => void;
}) {
  const [hovered, setHovered] = React.useState(false);
  const showRetry = isLastUser && !isSearching && !!onRetry;

  return React.createElement(
    "div",
    {
      onMouseEnter: () => setHovered(true),
      onMouseLeave: () => setHovered(false),
      style: { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "4px" },
    },
    React.createElement(
      "div",
      {
        className: "message-user",
        style: {
          backgroundColor: theme.accentDim,
          border: `1px solid ${theme.border}`,
          borderRadius: "8px",
          padding: "10px 14px",
          fontSize: "14px",
          color: theme.textPrimary,
          maxWidth: "80%",
        },
      },
      msg.content,
    ),
    showRetry
      ? React.createElement(
          "button",
          {
            type: "button",
            onClick: onRetry,
            style: {
              opacity: hovered || searchFailed ? 1 : 0,
              transition: "opacity 0.15s",
              background: "transparent",
              border: `1px solid ${theme.border}`,
              borderRadius: "4px",
              color: theme.textSecondary,
              fontSize: "11px",
              cursor: "pointer",
              padding: "3px 8px",
            },
          },
          "retry",
        )
      : null,
  );
}

function MessageThread({ messages, theme, isMobile, handlers, assistantCardsMode = "thread", isSearching = false, searchFailed = false }: {
  messages: MessageViewProps[] | null | undefined;
  theme: ReturnType<typeof getTheme>;
  isMobile: boolean;
  handlers: ChatHandlers;
  assistantCardsMode?: string;
  isSearching?: boolean;
  searchFailed?: boolean;
}) {
  if (!messages?.length) return null;
  const railLatest = assistantCardsMode === "rail-latest";
  const lastAssistantCardsIdx = railLatest ? findLastAssistantWithCardsIndex(messages) : -1;
  const lastUserIdx = messages
    ? messages.reduce((last: number, msg, idx: number) => (msg.role === "user" ? idx : last), -1)
    : -1;

  return React.createElement(
    "section",
    { className: "message-thread", style: { display: "grid", gap: "16px", marginBottom: "12px", paddingBottom: "4px" } },
    messages.map((msg, idx) => {
      if (msg.role === "user") {
        return React.createElement(UserMessageBubble, {
          key: msg.id || `user-${idx}`,
          msg,
          isLastUser: idx === lastUserIdx,
          isSearching,
          searchFailed,
          theme,
          onRetry: handlers.onRetry,
        });
      }
      if (msg.role === "assistant") {
        const assistantText = typeof msg.content === "string" ? msg.content.trim() : "";
        const hasCards = msg.cards?.length > 0;
        const isLatestCardTurn = railLatest && hasCards && idx === lastAssistantCardsIdx;
        const isEarlierCardTurn = railLatest && hasCards && idx < lastAssistantCardsIdx;

        if (!assistantText && !hasCards) return null;

        const cardGrid = (cards: CardViewProps[]) =>
          React.createElement(
            "div",
            { style: { display: "grid", gap: "10px" } },
            cards.map((card) =>
              React.createElement(RecommendationCard, {
                key: card.target.musicbrainzArtistId?.trim() || card.title,
                card,
                theme,
                isMobile,
                handlers,
              }),
            ),
          );

        const proseBlock = assistantText
          ? React.createElement(
              "div",
              {
                className: "assistant-reply",
                style: {
                  backgroundColor: theme.cardBg,
                  border: `1px solid ${theme.border}`,
                  borderRadius: "8px",
                  padding: "10px 14px",
                  fontSize: "14px",
                  color: theme.textPrimary,
                  lineHeight: "1.45",
                  maxWidth: "92%",
                },
              },
              assistantText,
            )
          : null;

        let cardsBlock: React.ReactNode = null;
        if (hasCards) {
          if (!railLatest) {
            cardsBlock = cardGrid(msg.cards);
          } else if (isLatestCardTurn) {
            cardsBlock = null;
          } else if (isEarlierCardTurn) {
            cardsBlock = React.createElement(
              "details",
              { className: "bandsearch-earlier-picks", style: { maxWidth: "100%" } },
              React.createElement(
                "summary",
                { style: { userSelect: "none" } },
                `Earlier picks (${msg.cards.length})`,
              ),
              cardGrid(msg.cards),
            );
          } else {
            cardsBlock = cardGrid(msg.cards);
          }
        }

        const railHint =
          railLatest && isLatestCardTurn && hasCards && !assistantText
            ? React.createElement(
                "p",
                {
                  style: {
                    fontSize: "13px",
                    color: theme.textSecondary,
                    margin: 0,
                    maxWidth: "92%",
                  },
                },
                "Recommendations are in the panel on the right.",
              )
            : null;

        const copyAllBlock =
          hasCards && handlers.onCopyAll
            ? React.createElement(
                "button",
                {
                  type: "button",
                  className: "copy-all-btn",
                  style: {
                    alignSelf: "flex-start",
                    background: "transparent",
                    border: `1px solid ${theme.border}`,
                    borderRadius: "6px",
                    color: theme.textTertiary,
                    fontSize: "12px",
                    cursor: "pointer",
                    padding: "3px 10px",
                  },
                  onClick: () => {
                    const text = msg.cards
                      .map((c) => `${c.title}${c.why ? ` — ${c.why}` : ""}`)
                      .join("\n");
                    handlers.onCopyAll?.(text);
                  },
                },
                "Copy all",
              )
            : null;

        if (!proseBlock && !cardsBlock && !railHint && !copyAllBlock) return null;

        return React.createElement(
          "div",
          {
            key: msg.id || `assistant-${idx}`,
            className: "message-assistant",
            style: { display: "grid", gap: "12px" },
          },
          proseBlock,
          railHint,
          cardsBlock,
          copyAllBlock,
        );
      }
      return null;
    }),
  );
}

export function ChatAppView({ viewProps, handlers }: { viewProps: ChatViewProps; handlers: ChatHandlers }) {
  const queryInputRef = React.useRef<HTMLInputElement>(null);
  const newChat = () => {
    if (queryInputRef.current) queryInputRef.current.value = "";
    handlers.onNewChat?.();
  };
  const theme = getTheme(viewProps.modeValue);
  const isMobile = viewProps.viewport === "mobile";
  const searchInFlight = viewProps.isLoading === true;
  const followNewest = useFollowNewest(viewProps.messages);

  const latestFromThread = getLatestAssistantCards(viewProps.messages);
  const legacyCards =
    !viewProps.messages && Array.isArray(viewProps.cards) && viewProps.cards.length > 0 ? viewProps.cards : [];
  const railCards = latestFromThread.length > 0 ? latestFromThread : legacyCards;
  const showRail = !isMobile && railCards.length > 0;

  return React.createElement(
    "main",
    {
      className: "bandsearch-chat-shell",
      style: {
        backgroundColor: theme.pageBg,
        color: theme.textPrimary,
        padding: isMobile ? "20px 16px 0" : "32px 24px 0",
        paddingBottom: isMobile ? "16px" : "20px",
        maxWidth: showRail ? "min(1120px, 100%)" : "760px",
        margin: "0 auto",
      },
    },
    React.createElement(
      "header",
      { style: { marginBottom: "24px", flexShrink: 0 } },
      React.createElement(
        "div",
        { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" } },
        React.createElement(
          "div",
          null,
          React.createElement(
            "h1",
            { style: { fontSize: "20px", fontWeight: "700", letterSpacing: "-0.02em", marginBottom: "3px" } },
            viewProps.headerTitle,
          ),
          React.createElement(
            "p",
            { style: { fontSize: "13px", color: theme.textSecondary } },
            viewProps.headerSubtitle,
          ),
        ),
        React.createElement(
          "div",
          { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" } },
          React.createElement("button", { type: "button", className: "action-btn chat-session-action", onClick: newChat }, t("chat.newChat")),
          handlers.onNavigateChats && React.createElement(
            "button",
            { type: "button", className: "action-btn chat-session-action", onClick: handlers.onNavigateChats },
            t("chat.chats"),
          ),
          React.createElement(
            "button",
            {
              type: "button",
              className: "action-btn",
              onClick: handlers.onNavigateSettings,
              style: {
                backgroundColor: theme.buttonBg,
                color: theme.buttonText,
                border: `1px solid ${theme.buttonBorder}`,
                borderRadius: "7px",
                padding: "5px 12px",
                fontSize: "12px",
              },
            },
            "Settings",
          ),
          React.createElement(
            "button",
            {
              type: "button",
              className: "action-btn",
              onClick: handlers.onNavigateSaved,
              style: {
                backgroundColor: theme.buttonBg,
                color: theme.buttonText,
                border: `1px solid ${theme.buttonBorder}`,
                borderRadius: "7px",
                padding: "5px 12px",
                fontSize: "12px",
              },
            },
            "Saved",
          ),
          React.createElement(ModePill, {
            modeValue: viewProps.modeValue,
            modeOptions: viewProps.modeOptions,
            onModeChange: handlers.onModeChange,
          }),
        ),
      ),
      viewProps.showRestoreBar && React.createElement("div", { className: "chat-restore-bar" },
        React.createElement("button", { type: "button", className: "action-btn chat-session-action", onClick: handlers.onContinueChat }, t("chat.continueChat")),
        React.createElement("button", { type: "button", className: "action-btn chat-session-action", onClick: newChat }, t("chat.newChat")),
      ),
      React.createElement("hr", { style: { border: "none", borderTop: `1px solid ${theme.border}`, margin: "0" } }),
    ),
    React.createElement(
      "div",
      { style: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" } },
      showRail
        ? React.createElement(
            "div",
            { className: "bandsearch-desktop-split" },
            React.createElement(
              "div",
              {
                ...followNewest,
                className: "bandsearch-chat-scroll bandsearch-chat-scroll--main",
                style: { overflowY: "auto", paddingBottom: "8px" },
              },
              React.createElement(StatusBanner, { status: viewProps.actionStatus }),
              React.createElement(MessageThread, {
                messages: viewProps.messages,
                theme,
                isMobile,
                handlers,
                assistantCardsMode: "rail-latest",
                isSearching: searchInFlight,
                searchFailed: viewProps.searchFailed,
              }),
              !viewProps.messages && viewProps.cards.length > 0
                ? React.createElement(
                    "p",
                    {
                      style: {
                        fontSize: "13px",
                        color: theme.textSecondary,
                        margin: "12px 0 0",
                      },
                    },
                    "Recommendations are in the panel on the right.",
                  )
                : null,
              !viewProps.messages && viewProps.cards.length === 0
                ? searchInFlight || viewProps.referenceNames?.length
                  ? null
                  : React.createElement(EmptyState, {
                      modeValue: viewProps.modeValue,
                      textSecondary: theme.textSecondary,
                      textTertiary: theme.textTertiary,
                    })
                : null,
            ),
            React.createElement(DesktopResultsRail, {
              cards: railCards,
              theme,
              isMobile,
              handlers,
            }),
          )
        : React.createElement(
            "div",
            {
              ...followNewest,
              className: "bandsearch-chat-scroll",
              style: { flex: 1, minHeight: 0, overflowY: "auto", paddingBottom: "8px" },
            },
            React.createElement(StatusBanner, { status: viewProps.actionStatus }),
            React.createElement(MessageThread, {
              messages: viewProps.messages,
              theme,
              isMobile,
              handlers,
              assistantCardsMode: "thread",
              isSearching: searchInFlight,
              searchFailed: viewProps.searchFailed,
            }),
            viewProps.messages
              ? null
              : viewProps.cards.length === 0
              ? searchInFlight || viewProps.referenceNames?.length
                ? null
                : React.createElement(EmptyState, {
                    modeValue: viewProps.modeValue,
                    textSecondary: theme.textSecondary,
                    textTertiary: theme.textTertiary,
                  })
              : React.createElement(
                  "section",
                  { style: { display: "grid", gap: "8px" } },
                  viewProps.cards.map((card) =>
                    React.createElement(RecommendationCard, {
                      key: card.target.musicbrainzArtistId?.trim() || card.title,
                      card,
                      theme,
                      isMobile,
                      handlers,
                    }),
                  ),
                ),
          ),
    ),
    React.createElement(
      "div",
      {
        className: "bandsearch-chat-composer",
        style: {
          marginTop: "12px",
          paddingTop: "16px",
          borderTop: `1px solid ${theme.border}`,
          backgroundColor: theme.pageBg,
        },
      },
      !!viewProps.referenceNames?.length && React.createElement(
        "p", { className: "chat-reference-names" },
        t("chat.referenceBands", { bands: viewProps.referenceNames.join(", ") }),
      ),
      !viewProps.messages?.length && !searchInFlight && handlers.onNavigateSaved && React.createElement(
        "div", { className: "chat-reference-actions" },
        React.createElement("button", { type: "button", className: "action-btn chat-session-action", onClick: handlers.onNavigateSaved }, t("chat.chooseBands")),
        !!viewProps.referenceNames?.length && React.createElement("button", { type: "button", className: "action-btn chat-session-action", onClick: handlers.onNewChat }, t("chat.startClean")),
      ),
      React.createElement(SearchInProgress, { visible: searchInFlight, label: viewProps.progressLabel, awaitingApi: viewProps.awaitingApi, theme, onStop: handlers.onStop }),
      React.createElement(FeedbackReactionBar, {
        visible: viewProps.showFeedbackBar === true,
        onFeedback: (type: string) => handlers.onFeedback?.(type),
        onDismiss: () => handlers.onFeedbackDismiss?.(),
      }),
      React.createElement(ObscurityTargetPicker, {
        target: validateObscurityTarget(viewProps.obscurityTarget),
        onTargetChange: (target: ObscurityTarget | undefined) => handlers.onObscurityTargetChange?.(target),
      }),
      React.createElement(
        "form",
        {
          "aria-busy": searchInFlight,
          onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const form = event.currentTarget;
            const queryInput = form.querySelector('input[name="query"]') as HTMLInputElement | null;
            if (!queryInput) return;
            const query = queryInput.value.trim();
            if (!query || viewProps.queryDisabled) return;
            queryInput.value = "";
            handlers.onQuerySubmit(query);
          },
          style: {
            display: "flex",
            flexDirection: isMobile ? "column" : "row",
            gap: "8px",
            margin: 0,
          },
        },
        React.createElement("input", {
          ref: queryInputRef,
          name: "query",
          type: "text",
          placeholder: viewProps.queryPlaceholder,
          disabled: viewProps.queryDisabled,
          className: "query-input",
          autoComplete: "off",
          style: {
            flex: "1",
            backgroundColor: theme.inputBg,
            color: theme.textPrimary,
            border: `1px solid ${theme.inputBorder}`,
            borderRadius: "8px",
            padding: "10px 14px",
            fontSize: "14px",
          },
        }),
        React.createElement(
          "button",
          {
            type: "submit",
            disabled: viewProps.queryDisabled,
            className: "recommend-btn",
            style: {
              backgroundColor: theme.accent,
              color: "#0a0d14",
              border: "none",
              borderRadius: "8px",
              padding: "10px 18px",
              fontWeight: "600",
              fontSize: "13px",
              letterSpacing: "0.01em",
              whiteSpace: "nowrap",
            },
          },
          searchInFlight ? "Answering…" : "Recommend",
        ),
      ),
      React.createElement(
        "p",
        {
          className: "bandsearch-ai-disclosure",
          style: {
            fontSize: "11px",
            color: theme.textTertiary,
            margin: "8px 0 0",
            lineHeight: 1.4,
          },
        },
        "AI-generated recommendations — a language model hosted in the EU (Scaleway, France) writes the picks and the explanations, verified against MusicBrainz. Not a human curator.",
      ),
    ),
  );
}
