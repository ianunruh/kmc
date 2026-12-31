import { useEffect, useState, type MouseEvent } from "react";

// A timestamp coordinates tabs. Only the server can establish a session.
export const SIGN_IN_KEY = "kmc.sign-in";
const lifetimeMs = 10 * 60_000;

type SignInStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export async function claimSignIn(
  storage: SignInStorage | undefined,
  locks: LockManager | undefined,
  takeOver: boolean,
) {
  // Serialize just the check and write. A browser lock alone would be
  // released as soon as the signing-in tab leaves for the identity provider.
  function claim() {
    const now = Date.now();
    const expires = Number(storage?.getItem(SIGN_IN_KEY));
    if (!takeOver && Number.isFinite(expires) && expires > now) return false;
    storage?.setItem(SIGN_IN_KEY, String(now + lifetimeMs));
    return true;
  }
  try {
    return locks ? await locks.request(SIGN_IN_KEY, claim) : claim();
  } catch {
    // A user-initiated sign-in still works with storage or locks blocked.
    return true;
  }
}

export function completeSignIn() {
  try {
    window.localStorage.removeItem(SIGN_IN_KEY);
  } catch {
    // Other tabs can still retry manually.
  }
}

export function useSignInPending(onRestored?: () => void) {
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    const storage = browserStorage();
    if (!storage) return;
    let timeout: number;
    function checkPending(value: string | null) {
      window.clearTimeout(timeout);
      const remaining = Math.min(Number(value) - Date.now(), lifetimeMs);
      setWaiting(remaining > 0);
      if (remaining > 0) timeout = window.setTimeout(() => setWaiting(false), remaining);
    }
    function onStorage(event: StorageEvent) {
      if (event.storageArea !== storage || event.key !== SIGN_IN_KEY) return;
      checkPending(event.newValue);
      if (event.newValue === null) onRestored?.();
    }
    try {
      checkPending(storage.getItem(SIGN_IN_KEY));
    } catch {
      return;
    }
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.clearTimeout(timeout);
    };
  }, [onRestored]);

  return waiting;
}

function reconnect() {
  // Retry only the current document as a GET. Never replay an action or send
  // waiting tabs through the gateway's cookie-clearing endpoint.
  window.location.replace(window.location.href.split("#")[0]);
}

export function useSignIn(start: () => void | Promise<void>) {
  const [signingIn, setSigningIn] = useState(false);
  const waiting = useSignInPending(reconnect);

  async function signIn(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (signingIn) return;
    setSigningIn(true);
    if (await claimSignIn(browserStorage(), navigator.locks, waiting)) {
      await start();
    } else {
      setSigningIn(false);
    }
  }

  return { signIn, signingIn, waiting };
}
