export const config = { path: "/calculator-ad-eligibility", method: "GET" };

export default function calculatorAdEligibility(_request, context) {
  // Use only Netlify's per-request location, never client headers or cookies.
  const allowed = context?.deploy?.context === "production" &&
    context.deploy.published === true &&
    context.geo?.country?.code === "IN";

  return Response.json(allowed, {
    headers: {
      "Cache-Control": "private, no-store",
      "Netlify-CDN-Cache-Control": "no-store",
    },
  });
}
