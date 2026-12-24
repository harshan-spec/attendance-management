"use client";

import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import { canLoadCalculatorAd } from "./ad-eligibility";

const publisher = "ca-pub-2851684575995607";

export function CalculatorAd({ origin }: { origin: string }) {
  const adRef = useRef<HTMLModElement>(null);
  const [approval, setApproval] = useState<AbortSignal | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const revoke = () => {
      controller.abort();
      setApproval(null);
    };
    // Do not carry an earlier location decision into a restored page.
    window.addEventListener("pagehide", revoke);
    void canLoadCalculatorAd(origin, window.location.origin, controller.signal).then((allowed) => {
      if (allowed && !controller.signal.aborted) setApproval(controller.signal);
    });
    return () => {
      window.removeEventListener("pagehide", revoke);
      revoke();
    };
  }, [origin]);

  useEffect(() => {
    const ad = adRef.current;
    if (!approval || !ad) return;
    const observer = new MutationObserver(() => {
      if (ad.getAttribute("data-ad-status") === "unfilled") setUnavailable(true);
    });
    observer.observe(ad, { attributes: true, attributeFilter: ["data-ad-status"] });
    return () => observer.disconnect();
  }, [approval]);

  function requestAd() {
    // The script can finish loading after pagehide, before React removes the slot.
    if (!approval || approval.aborted) return;
    const ad = adRef.current;
    if (!ad || ad.hasAttribute("data-adsbygoogle-status") || ad.dataset.requested) return;
    if (ad.getBoundingClientRect().width === 0) return;
    ad.dataset.requested = "true";
    try {
      const adWindow = window as Window & { adsbygoogle?: Record<string, never>[] };
      (adWindow.adsbygoogle ??= []).push({});
    } catch {
      setUnavailable(true);
    }
  }

  if (!approval || approval.aborted) return null;
  return <>
    <Script id="attendly-adsense" src={`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${publisher}`} strategy="afterInteractive" crossOrigin="anonymous" onReady={requestAd} onError={() => setUnavailable(true)} />
    <aside className="calculator-ad" aria-label="Advertisement" hidden={unavailable}>
      <span className="calculator-ad-label">Advertisement</span>
      <ins ref={adRef} className="adsbygoogle" style={{ display: "block" }} data-ad-client={publisher} data-ad-slot="3113067230" data-ad-format="auto" data-full-width-responsive="true" />
    </aside>
  </>;
}
