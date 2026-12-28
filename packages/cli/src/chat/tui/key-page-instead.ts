import { hasUsableOAuthClient } from "../../connect/providers.js";
import { wayWithoutKey, type WayWithoutKey } from "../ways-without-key.js";
import type { AuthMethod } from "./auth-menu-offers.js";

const GOOGLE_KEY: WayWithoutKey = {
  id: "google",
  name: "Google AI Studio",
  says: "Google may use what you send with a free key.",
  page: "https://aistudio.google.com/apikey",
  vendor: "google",
};

/**
 * A sign-in that needs a client ID of one's own, and has none, ends in a key all the same: so it goes straight to the page where the
 * key is made. With a client ID it stays the sign-in that it is.
 */
export const keyPageInstead = (
  method: AuthMethod,
  env: NodeJS.ProcessEnv,
): WayWithoutKey | undefined =>
  method === "oauth-google" && !hasUsableOAuthClient("google", { env })
    ? (wayWithoutKey("google") ?? GOOGLE_KEY)
    : undefined;
