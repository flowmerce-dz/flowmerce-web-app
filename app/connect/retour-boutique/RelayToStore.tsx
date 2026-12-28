"use client";

// Dernière étape de la connexion d'une extension (WooCommerce). Le code d'autorisation est dans
// le fragment (#…) de l'adresse : il n'est jamais envoyé au serveur. Il est transmis à l'onglet de
// la boutique, qui a ouvert celui-ci, à l'adresse montrée au vendeur et à aucune autre. Un lien
// d'autorisation reçu par message n'a pas d'onglet d'origine : rien n'est transmis.
// C'est la page de la boutique qui referme cet onglet.

import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import {
  AuthShell,
  AUTH_ASIDE_TEXT,
  AUTH_ASIDE_TITLE,
  AUTH_NOTICE_ERROR,
  AUTH_NOTICE_OK,
} from "@/components/auth/AuthShell";

const CALLBACK_TYPE = "flowmerce:callback";
const ACK_TYPE = "flowmerce:ack";
const SEND_DELAYS_MS = [0, 3_000, 6_000];
/** Après le dernier envoi, la boutique a encore le temps d'échanger le code (8 s au plus). */
const DEADLINE_MS = 18_000;
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];

export type RelayMessage = { heading: string; text: string; tone: "info" | "ok" | "error" };

const RESTART = "Fermez cet onglet, puis recommencez la connexion depuis la page Flowmerce de votre boutique.";

const WAITING: RelayMessage = {
  heading: "Transmission à votre boutique",
  text: "Transmission de la connexion à la page Flowmerce de votre boutique… Gardez cet onglet ouvert quelques secondes.",
  tone: "info",
};

const FAILED: RelayMessage = {
  heading: "Connexion non transmise",
  text: `La connexion n’a pas pu être transmise à la page Flowmerce de votre boutique. ${RESTART}`,
  tone: "error",
};

/** Page rechargée après le relais : rien n'est affirmé, l'état se lit dans la boutique. */
const NOTHING_TO_RELAY: RelayMessage = {
  heading: "Retour de Flowmerce",
  text: "Vous pouvez fermer cet onglet et revenir sur la page Flowmerce de votre boutique.",
  tone: "info",
};

/** Réponses de la boutique, après l'échange du code par son serveur. */
const OUTCOMES: Record<string, RelayMessage> = {
  connected: {
    heading: "Boutique connectée à Flowmerce",
    text: "Flowmerce est connecté à votre boutique. Vous pouvez fermer cet onglet et revenir sur la page Flowmerce de votre boutique.",
    tone: "ok",
  },
  pending: {
    heading: "Boutique connectée à Flowmerce",
    text: "Flowmerce est connecté à votre boutique, mais doit encore valider votre compte vendeur : la connexion sera pleinement active après cette validation. Vous pouvez fermer cet onglet et revenir sur la page Flowmerce de votre boutique.",
    tone: "ok",
  },
  denied: {
    heading: "Connexion refusée",
    text: "Vous avez refusé la connexion : votre boutique n’est pas connectée. Fermez cet onglet. Pour la connecter, recommencez depuis la page Flowmerce de votre boutique.",
    tone: "error",
  },
  expired: {
    heading: "Demande expirée",
    text: `Cette demande de connexion a expiré : votre boutique n’est pas connectée. ${RESTART}`,
    tone: "error",
  },
  invalid: {
    heading: "Connexion impossible",
    text: `Cette demande de connexion n’est pas valable : votre boutique n’est pas connectée. ${RESTART}`,
    tone: "error",
  },
  unavailable: {
    heading: "Connexion non terminée",
    text: "Flowmerce ou votre boutique n’a pas pu terminer la connexion, et cette demande ne peut plus servir. Fermez cet onglet et revenez sur la page Flowmerce de votre boutique : si elle n’y apparaît pas connectée, recommencez la connexion dans quelques minutes.",
    tone: "error",
  },
};

/** Origine exacte, en https (ou locale) : postMessage ne reçoit donc jamais « * ». */
function isStoreOrigin(value: string): boolean {
  try {
    const { origin, protocol, hostname } = new URL(value);
    return origin === value && (protocol === "https:" || (protocol === "http:" && LOCAL_HOSTS.includes(hostname)));
  } catch {
    return false;
  }
}

/** Ce que le relais utilise de `window`. */
type RelayWindow = {
  location: { hash: string; pathname: string };
  history: { replaceState(data: unknown, unused: string, url?: string | null): void };
  opener: { postMessage(message: unknown, targetOrigin: string): void } | null;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};

/**
 * Lit le fragment, le retire de l'adresse, transmet le code et attend la réponse de la boutique.
 * `started` : un seul passage, même si l'effet est rejoué (mode strict en développement).
 */
export function relayToStore(
  started: { current: boolean },
  win: RelayWindow,
  show: (message: RelayMessage) => void,
): void {
  if (started.current) return;
  started.current = true;

  const params = new URLSearchParams(win.location.hash.slice(1));
  win.history.replaceState(null, "", win.location.pathname);

  const state = params.get("state");
  if (!state) return show(NOTHING_TO_RELAY);

  const store = params.get("boutique") ?? "";
  const { opener } = win;
  if (!opener || !isStoreOrigin(store)) return show(FAILED);

  const message = { type: CALLBACK_TYPE, code: params.get("code") ?? "", state, error: params.get("error") ?? "" };
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown; outcome?: unknown } | null;
    if (event.origin !== store || data?.type !== ACK_TYPE) return;
    if (typeof data.outcome !== "string" || !Object.hasOwn(OUTCOMES, data.outcome)) return;
    finish(OUTCOMES[data.outcome]);
  };
  const timers = SEND_DELAYS_MS.map((delay) => setTimeout(() => opener.postMessage(message, store), delay));
  timers.push(setTimeout(() => finish(FAILED), DEADLINE_MS));

  function finish(result: RelayMessage) {
    timers.forEach(clearTimeout);
    win.removeEventListener("message", onMessage);
    show(result);
  }

  win.addEventListener("message", onMessage);
}

const NOTICE = {
  info: "flex items-start gap-2.5 text-[14px] leading-relaxed text-body",
  ok: AUTH_NOTICE_OK,
  error: AUTH_NOTICE_ERROR,
} as const;

export function RelayToStore() {
  const [message, setMessage] = useState(WAITING);
  const started = useRef(false);

  useEffect(() => relayToStore(started, window, setMessage), []);

  return (
    <AuthShell
      title={message.heading}
      subtitle="Dernière étape de la connexion de votre boutique."
      aside={
        <div>
          <p className={AUTH_ASIDE_TITLE}>Connexion à une plateforme</p>
          <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>
            Vous gardez la main : vous pouvez révoquer l’accès à tout moment depuis votre tableau de bord.
          </p>
        </div>
      }
      footer="Flowmerce ne partage vos informations qu’avec la plateforme à l’origine de la demande."
    >
      <p role={message.tone === "error" ? "alert" : "status"} className={NOTICE[message.tone]}>
        {message === WAITING && <Loader2 size={16} className="mt-1 shrink-0 animate-spin" aria-hidden />}
        {message.tone === "ok" && <CheckCircle2 size={16} className="mt-px shrink-0" aria-hidden />}
        {message.tone === "error" && <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />}
        {message.text}
      </p>
    </AuthShell>
  );
}
