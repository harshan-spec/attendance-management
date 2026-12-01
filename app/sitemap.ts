import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: new URL("/guides", siteUrl).toString(), changeFrequency: "monthly", priority: 0.8 },
    { url: new URL("/about", siteUrl).toString(), changeFrequency: "yearly", priority: 0.5 },
    { url: new URL("/attendance-calculator", siteUrl).toString(), changeFrequency: "monthly", priority: 1 },
    { url: new URL("/privacy", siteUrl).toString(), changeFrequency: "yearly", priority: 0.4 },
    { url: new URL("/terms", siteUrl).toString(), changeFrequency: "yearly", priority: 0.4 },
    { url: new URL("/contact", siteUrl).toString(), changeFrequency: "yearly", priority: 0.3 },
  ];
}
