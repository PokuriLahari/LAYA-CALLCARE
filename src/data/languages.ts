import type { SupportedLanguage } from "../types/laya";

export const INDIAN_LANGUAGES: SupportedLanguage[] = [
  {
    code: "te",
    name: "Telugu",
    nativeName: "తెలుగు",
    bcp47: "te-IN",
    greeting:
      "నమస్కారం! నేను లయా కేర్‌కాల్ సహాయకుడిని. మీకు ఏ డాక్టర్ లేదా ఆసుపత్రి అపాయింట్‌మెంట్ కావాలి?",
  },
  {
    code: "hi",
    name: "Hindi",
    nativeName: "हिन्दी",
    bcp47: "hi-IN",
    greeting:
      "नमस्ते! मैं लया केयरकॉल हूँ। कृपया बताएं, आपको किस डॉक्टर या अस्पताल में अपॉइंटमेंट चाहिए?",
  },
  {
    code: "en",
    name: "English",
    nativeName: "English",
    bcp47: "en-IN",
    greeting:
      "Namaste! I am CareCall by Laya. How may I help you find a doctor or book an appointment today?",
  },
  {
    code: "ta",
    name: "Tamil",
    nativeName: "தமிழ்",
    bcp47: "ta-IN",
    greeting:
      "வணக்கம்! நான் லயா கேர்கால் உதவியாளர். உங்களுக்கு எந்த மருத்துவர் அல்லது மருத்துவமனை நேரம் வேண்டும்?",
  },
  {
    code: "kn",
    name: "Kannada",
    nativeName: "ಕನ್ನಡ",
    bcp47: "kn-IN",
    greeting:
      "ನಮಸ್ಕಾರ! ನಾನು ಲಯಾ ಕೇರ್‌ಕಾಲ್ ಸಹಾಯಕ. ನಿಮಗೆ ಯಾವ ವೈದ್ಯರ ಅಥವಾ ಆಸ್ಪತ್ರೆಯ ಸಮಯ ಬೇಕು?",
  },
  {
    code: "ml",
    name: "Malayalam",
    nativeName: "മലയാളം",
    bcp47: "ml-IN",
    greeting:
      "നമസ്കാരം! ഞാൻ ലയ കെയർകോൾ സഹായിയാണ്. ഏത് ഡോക്ടറെയാണ് അല്ലെങ്കിൽ ആശുപത്രിയാണ് നിങ്ങൾക്ക് വേണ്ടത്?",
  },
  {
    code: "mr",
    name: "Marathi",
    nativeName: "मराठी",
    bcp47: "mr-IN",
    greeting:
      "नमस्कार! मी लया केअरकॉल आहे. तुम्हाला कोणत्या डॉक्टरची किंवा रुग्णालयाची अपॉइंटमेंट हवी आहे?",
  },
  {
    code: "bn",
    name: "Bengali",
    nativeName: "বাংলা",
    bcp47: "bn-IN",
    greeting:
      "নমস্কার! আমি লয়া কেয়ারকল। আপনার কোন ডাক্তার বা হাসপাতালের অ্যাপয়েন্টমেন্ট প্রয়োজন?",
  },
  {
    code: "gu",
    name: "Gujarati",
    nativeName: "ગુજરાતી",
    bcp47: "gu-IN",
    greeting:
      "નમસ્તે! હું લયા કેરકોલ છું. તમારે કયા ડૉક્ટર અથવા હોસ્પિટલની એપોઇન્ટમેન્ટ જોઈએ છે?",
  },
  {
    code: "pa",
    name: "Punjabi",
    nativeName: "ਪੰਜਾਬੀ",
    bcp47: "pa-IN",
    greeting:
      "ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਮੈਂ ਲਯਾ ਕੇਅਰਕਾਲ ਹਾਂ। ਤੁਹਾਨੂੰ ਕਿਸ ਡਾਕਟਰ ਜਾਂ ਹਸਪਤਾਲ ਦੀ ਮੁਲਾਕਾਤ ਚਾਹੀਦੀ ਹੈ?",
  },
  {
    code: "or",
    name: "Odia",
    nativeName: "ଓଡ଼ିଆ",
    bcp47: "or-IN",
    greeting:
      "ନମସ୍କାର! ମୁଁ ଲୟା କେୟାରକଲ୍। ଆପଣଙ୍କୁ କେଉଁ ଡାକ୍ତର କିମ୍ବା ହସ୍ପିଟାଲରେ ସମୟ ଦରକାର?",
  },
  {
    code: "ur",
    name: "Urdu",
    nativeName: "اردو",
    bcp47: "ur-IN",
    greeting:
      "السلام علیکم! میں لیا کیئر کال ہوں۔ آپ کو کس ڈاکٹر یا اسپتال کا وقت درکار ہے؟",
  },
];

export const QUICK_PROMPTS_BY_LANGUAGE: Record<string, string[]> = {
  te: [
    "హైదరాబాద్‌లో గుండె ఆసుపత్రులు చూపించండి",
    "డాక్టర్ కవిత రావు వద్ద రేపు ఉదయం అపాయింట్‌మెంట్ కావాలి",
    "కంటి డాక్టర్ వివరాలు చెప్పండి",
  ],
  hi: [
    "हैदराबाद में दिल के अस्पताल दिखाएं",
    "डॉ. कविता राव के पास कल सुबह का समय देखें",
    "मेरी आने वाली अपॉइंटमेंट दिखाएं",
  ],
  en: [
    "Find cardiology hospitals in Hyderabad",
    "Check Dr. Kavitha Rao's available slots",
    "Book an appointment for Lakshmi Devi",
  ],
};
