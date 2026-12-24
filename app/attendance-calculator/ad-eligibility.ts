export async function canLoadCalculatorAd(siteOrigin: string, pageOrigin: string, signal: AbortSignal) {
  if (pageOrigin !== siteOrigin || pageOrigin !== "https://attendly-svce.netlify.app") return false;

  try {
    const response = await fetch("/calculator-ad-eligibility", {
      cache: "no-store",
      credentials: "omit",
      mode: "same-origin",
      redirect: "error",
      signal,
    });
    return response.status === 200 &&
      response.headers.get("content-type")?.split(";")[0] === "application/json" &&
      (await response.json()) === true && !signal.aborted;
  } catch {
    // A missing endpoint, failed lookup or malformed response leaves ads disabled.
    return false;
  }
}
