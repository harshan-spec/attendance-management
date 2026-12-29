import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, LegalSection } from "@/app/legal/LegalPage";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "Learn what Attendly stores, how it is used, and how to remove your account data.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return <LegalPage title="Privacy policy" summary="This page explains the information Attendly processes when you use the attendance calculator, dashboard, account, and timetable features.">
    <p className="legal-updated">Updated December 24, 2026</p>
    <LegalSection title="Information you enter">
      <p>An account uses your email address, display name, phone number, batch number, and academic profile (department, section, study year, semester, academic year, and an optional link to the college timetable). Your Attendly workspace can contain subjects, internal assessment marks, dated attendance records and notes, your weekly timetable, attendance targets, and display preferences.</p>
      <p>The public calculator works without an account and calculates from the numbers you enter in that page. Preview mode stores its sample workspace in this browser only. Signing in stores your account workspace with Supabase.</p>
    </LegalSection>
    <LegalSection title="How information is used">
      <p>Attendly uses account and workspace information to sign you in, save and display your records, calculate attendance, plan future classes, and provide account recovery and deletion.</p>
      <p>As you fill in academic details during signup, Attendly may look up a timetable before you submit the form. For timetable searches, our server sends your department, academic year, year of study, odd or even semester and section to the Sri Venkateswara College of Engineering website. It can retrieve the matching public PDF for display.</p>
    </LegalSection>
    <LegalSection title="Storage and service providers">
      <p>Supabase handles authentication, verification and recovery emails, and database storage. Netlify hosts this site and its server routes. These services process network requests and may keep technical logs. Attendly does not sell attendance or academic profile data.</p>
      <p>Cookies maintain your session and help verify password recovery. Your browser may save preview records in local storage and cache timetable PDFs and source links in IndexedDB. These copies may remain after sign-out or account deletion. You can remove them by clearing Attendly’s site data on that device. A temporary session storage flag lets us show a confirmation after account deletion.</p>
      <p>When you submit website feedback, Attendly stores the category and message with your account ID in Supabase so the administrator can review issues and suggestions. Avoid including passwords or personal records.</p>
    </LegalSection>
    <LegalSection title="Advertising on the public calculator">
      <p>The calculator uses Netlify’s IP-based country estimate to check whether to request ads. Only visits identified as being in India qualify. The calculator remains available worldwide.</p>
      <p>When the calculator loads Google AdSense, Google and its advertising partners may use cookies, IP addresses, device identifiers and browsing information to serve, personalize and measure ads. Attendly’s ad code does not include your entered period counts or saved academic records in its ad requests.</p>
      <p>Third-party vendors, including Google, may use cookies to serve ads based on your prior visits to Attendly or other sites. Google’s advertising cookies can help Google and its partners serve ads based on visits to this site and other sites. You can manage personalized advertising in <a href="https://adssettings.google.com/" target="_blank" rel="noopener noreferrer">Google Ads Settings</a> and opt out of some participating third-party vendors through the <a href="https://optout.aboutads.info/" target="_blank" rel="noopener noreferrer">Digital Advertising Alliance opt-out page</a>. Learn more about <a href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noopener noreferrer">how Google uses data on partner sites</a>. Where an advertising consent message is presented, you can review the choices available there.</p>
    </LegalSection>
    <LegalSection title="Retention and deletion">
      <p>Use <strong>Settings → Delete account</strong> while signed in to permanently delete your account and workspace. This action cannot be undone. Feedback may remain after its link to your account is removed, including any identifying details you typed in the message. Provider logs and backups follow each provider’s retention practices.</p>
      <p>You can export attendance reports as CSV before deleting your account. Do not include information about other students in your records.</p>
    </LegalSection>
    <LegalSection title="Your choices and contact">
      <p>You can edit your workspace in Attendly, download attendance data from Reports, or delete your account from Settings. For privacy questions, visit the <Link href="/contact">Contact page</Link>.</p>
    </LegalSection>
    <LegalSection title="Updates">
      <p>This notice may be updated when Attendly's features or data practices change. The date at the top will be revised when the notice changes.</p>
    </LegalSection>
  </LegalPage>;
}
