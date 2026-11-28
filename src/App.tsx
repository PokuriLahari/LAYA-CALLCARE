/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import CairnAgentsLanding from "@/components/ui/cairn-agents-landing";
import { CareCallConsole } from "./components/CareCallConsole";

export default function App() {
  return (
    <CairnAgentsLanding
      brand="Laya"
      palette="ember"
      scheme="light"
      nav={[
        { label: "CareCall", href: "#carecall" },
        { label: "Listen", href: "#demo" },
        { label: "How it works", href: "#product" },
        { label: "Hospitals", href: "#customers" },
      ]}
      login={null}
      action={{ label: "Partner with us" }}
      announcement={{
        label: "Now in Telugu, Hindi & 12 Indian languages",
        href: "#carecall",
      }}
      title={"Every patient call,\nanswered kindly."}
      subtitle="Laya CareCall helps elderly patients find verified hospitals, check doctor availability, and book appointments calmly in their own language."
      heroSlot={<CareCallConsole />}
      liveCalls={386}
      scenarios={[
        {
          label: "Telugu OPD",
          alert:
            "నాన్నగారికి హైదరాబాద్‌లో గుండె డాక్టర్ అపాయింట్‌మెంట్ కావాలి.",
          reply:
            "బంజారా హిల్స్‌లోని కేర్ హాస్పిటల్‌లో డాక్టర్ కవిత రావు ఉదయం 9:30కి అందుబాటులో ఉన్నారు. బుక్ చేయమంటారా?",
          replyLink: { label: "Try CareCall", href: "#carecall" },
          voice: "అవును, దయచేసి 9:30కి బుక్ చేయండి.",
        },
        {
          label: "Hindi Checkup",
          alert:
            "माँ को चलने में दिक्कत है, डॉक्टर कविता राव से बात करनी है।",
          reply:
            "मैं अभी उनके उपलब्ध समय देख रहा हूँ। कल सुबह 11:15 बजे का समय खाली है, क्या मैं कन्फर्म करूँ?",
          replyLink: { label: "Try CareCall", href: "#carecall" },
          voice: "जी हाँ, बिल्कुल। धन्यवाद बेटा।",
        },
        {
          label: "Emergency",
          alert:
            "My father is feeling sudden severe chest pain and sweating right now.",
          reply:
            "Please call 108 or 112 immediately for an ambulance or go to the nearest emergency room right away.",
          replyLink: { label: "See safety rules", href: "#product" },
          voice: "Thank you, calling 108 right now.",
        },
      ]}
      logos={[
        { name: "Care Heart", style: "serif", color: "#7a2e1d" },
        { name: "Apollo Jubilee", style: "round", color: "#0f7c6e" },
        { name: "Yashoda", style: "mono", color: "#5b3a8c" },
        { name: "Manipal Care", style: "script", color: "#b4471f" },
        { name: "Ramesh Cardiac", style: "badge", color: "#d9480f" },
        { name: "MIOT Elder", style: "serif", color: "#2f5d3a" },
      ]}
      logosLabel="Connected with verified hospital OPDs across India"
      canvas={{
        kicker: "CareCall architecture",
        heading: "Built for elderly patients\nand every Indian language",
        title: "CareCall Studio",
        text: "Laya pairs Gemini tool calling with verified hospital directories and gentle voice synthesis so no elder ever struggles with confusing portals.",
        steps: [
          {
            title: "Search verified hospitals",
            panel: "create",
            text: "Retrieves official hospital pages, addresses, specialities, and OPD timings without ever inventing availability.",
          },
          {
            title: "Protect patient safety",
            panel: "policies",
            text: "Asks one question at a time, confirms details before booking, and routes chest pain or stroke symptoms straight to 108 / 112.",
          },
          {
            title: "Test multilingual calls",
            panel: "simulate",
            text: "Simulate elderly callers speaking Telugu, Hindi, Tamil, or Kannada before routing live patients.",
          },
          {
            title: "Book & manage slots",
            panel: "deploy",
            text: "Registers patients, reserves real doctor slots, and handles rescheduling or cancellations seamlessly.",
          },
        ],
        policies: [
          {
            id: "confirm",
            title: "Confirm all details before booking",
            text: "Repeat doctor, hospital, date, and time before saving.",
            on: true,
          },
          {
            id: "one-q",
            title: "Ask only one question at a time",
            text: "Keep sentences short and calm for elderly callers.",
            on: true,
          },
          {
            id: "emergency",
            title: "Immediate 108 / 112 emergency routing",
            text: "Never schedule routine OPD when urgent symptoms appear.",
            on: true,
          },
          {
            id: "never-invent",
            title: "Strictly backend-verified slots only",
            text: "Zero hallucinated doctors or appointment times.",
            on: true,
          },
        ],
        personas: [
          "Elderly Telugu",
          "Hindi speaker",
          "Hard of hearing",
          "First-time caller",
          "In a hurry",
        ],
        intents: [
          "Cardiology OPD",
          "Eye checkup",
          "Reschedule slot",
          "Cancel visit",
          "Hospital address",
          "Morning slot",
        ],
        channels: [
          {
            id: "phone",
            label: "Voice Helpline",
            detail: "Toll-free Indian languages",
            icon: "phone",
            on: true,
          },
          {
            id: "chat",
            label: "Laya Web Orb",
            detail: "CareCall interactive console",
            icon: "chat",
            on: true,
          },
          {
            id: "whatsapp",
            label: "WhatsApp",
            detail: "Appointment reminders",
            icon: "whats",
            on: true,
          },
          {
            id: "email",
            label: "Family Summary",
            detail: "Caregiver confirmation",
            icon: "mail",
            on: false,
          },
        ],
        samples: [
          { name: "hyderabad-cardiology-hospitals.pdf", size: 248000 },
          { name: "telugu-elderly-prompts.md", size: 18400 },
          { name: "emergency-108-protocol.xlsx", size: 96200 },
        ],
      }}
      call={{
        kicker: "Listen in",
        title: "Patient, every time.\nIn their own mother tongue.",
        text: "A cardiology booking call, start to finish. Laya checks verified hospital availability, asks one gentle question at a time, and confirms before booking.",
        data: {
          caller: "Lakshmi Devi",
          topic: "Cardiology OPD · Hyderabad",
          memory: [
            "Preferred language: Telugu / English",
            "Speak slowly and clearly",
          ],
          outcome: "Booked in 1:18 · Dr. Kavitha Rao · Nov 29, 09:30 AM",
          lines: [
            {
              who: "caller",
              mood: -0.45,
              text: "Hello? I need to see a heart doctor in Banjara Hills, please. My son usually helps me with the phone.",
            },
            {
              who: "agent",
              mood: -0.15,
              memory: "Location · Banjara Hills, Cardiology",
              text: "Namaste, Lakshmi garu. Don't worry at all, I will take care of it slowly. At Care Heart Hospital in Banjara Hills, Dr. Kavitha Rao has morning openings tomorrow.",
            },
            {
              who: "caller",
              mood: 0.15,
              text: "Morning is best for me. Around nine or nine-thirty?",
            },
            {
              who: "agent",
              mood: 0.55,
              memory: "Slot verified · Nov 29, 09:30 AM",
              text: "Yes, 9:30 AM tomorrow is open. Should I confirm your appointment with Dr. Kavitha Rao for tomorrow at 9:30 AM?",
            },
            {
              who: "caller",
              mood: 0.9,
              text: "Yes please, confirm that. Thank you so much for being so patient.",
            },
          ],
        },
      }}
      stats={{
        kicker: "Zero hold music",
        title: "Care that waits for you.",
        items: [
          {
            value: 0,
            from: 548,
            clock: true,
            label: "Average wait time",
            note: "Clinic phone average 9:08",
          },
          { value: 97, suffix: "%", label: "Bookings confirmed in one call" },
          { value: 12, label: "Indian languages supported" },
          { value: 100, suffix: "%", label: "Verified backend slot accuracy" },
        ],
      }}
      quotes={{
        kicker: "From patients & clinics",
        items: [
          {
            quote:
              "My mother could speak in simple Telugu and book her heart checkup by herself without waiting for me to come home from work.",
            name: "Suresh Reddy",
            role: "Caregiver",
            company: "Hyderabad",
          },
          {
            quote:
              "It never rushes elderly patients, never invents an OPD slot, and immediately guides emergency symptoms to 108.",
            name: "Dr. Kavitha Rao",
            role: "Senior Cardiologist",
            company: "Care Heart Hospital",
          },
        ],
      }}
      cta={{
        kicker: "Bring Laya to your hospital",
        title: "Quiet phones.\nCared-for elders.",
        text: "Connect your verified doctor schedules and serve every patient warmly in Telugu, Hindi, Tamil, Kannada, and more.",
        action: "Partner with us",
        assurances: [
          "108 / 112 Emergency Safe",
          "Verified Slots Only",
          "12 Indian Languages",
        ],
      }}
      footer={{
        tagline:
          "Laya CareCall: patient-friendly healthcare appointment assistance in every Indian language.",
        columns: [
          {
            title: "CareCall",
            links: [
              { label: "Voice Assistant", href: "#carecall" },
              { label: "Listen to a Call", href: "#demo" },
              { label: "How It Works", href: "#product" },
            ],
          },
          {
            title: "Hospitals",
            links: [
              { label: "Verified Directory", href: "#customers" },
              { label: "Partner With Us", href: "#talk" },
            ],
          },
          {
            title: "Safety",
            links: [
              { label: "Emergency 108 / 112", href: "#carecall" },
              { label: "Appointment Scope", href: "#product" },
            ],
          },
        ],
        note: "For appointment assistance only, not medical diagnosis.",
      }}
      onTalk={async (data) => {
        const res = await fetch("/api/talk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        if (!res.ok) throw new Error("Failed");
      }}
      onSubscribe={async (email) => {
        const res = await fetch("/api/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });
        if (!res.ok) throw new Error("Failed");
      }}
    />
  );
}
