'use client';

import { useEffect, useState } from 'react';

/**
 * Core-flow language option: English (default), Urdu, Roman Urdu.
 *
 * Coverage is deliberately scoped to the main screens and controls
 * (header, home, send/receive headings and buttons, status labels,
 * progress labels, safety number, expiry countdown, join form, waiting/
 * reconnecting/resuming status, completion, download/share, end-session,
 * large-file and keep-open hints). Toasts and error detail strings remain
 * English for now; every key below exists in all three languages so nothing falls
 * back half-translated inside the covered surface.
 */
export type Language = 'en' | 'ur' | 'roman';

export const LANGUAGE_STORAGE_KEY = 'sharebridge_language';
export const LANGUAGE_CHANGE_EVENT = 'sharebridge-language-change';

export const LANGUAGE_OPTIONS: Array<{ value: Language; label: string }> = [
  { value: 'en', label: 'English' },
  { value: 'ur', label: 'اردو' },
  { value: 'roman', label: 'Roman Urdu' }
];

const en = {
  send: 'Send',
  receive: 'Receive',
  history: 'History',
  settings: 'Settings',
  howToUse: 'How to Use',
  sendFiles: 'Send files',
  receiveFiles: 'Receive files',
  homeTitle: 'Share files & text between devices.',
  homeSubtitle: 'Send files or text with a simple code. Private, secure, and works across networks.',
  startTransfer: 'Start Transfer',
  privateSecure: 'Private and secure',
  simpleCode: 'Simple 6-digit code',
  worksAcross: 'Works across networks',
  sendTitle: 'Send Files & Text',
  sendSubtitle: 'Select files, a folder, or text to share.',
  receiveInstead: 'Receive instead',
  receiveTitle: 'Receive Files & Text',
  receiveSubtitle: 'Enter the 6-digit code or open the receiver link.',
  sendInstead: 'Send instead',
  back: 'Back',
  status: 'Status',
  ready: 'Ready',
  selectingFiles: 'Selecting Files',
  preparing: 'Preparing',
  waitingForReceiver: 'Waiting for Receiver',
  joining: 'Joining',
  connecting: 'Connecting',
  waitingForApproval: 'Waiting for Approval',
  transferring: 'Transferring',
  completed: 'Completed',
  declined: 'Declined',
  cancelled: 'Cancelled',
  codeExpired: 'Code Expired',
  interrupted: 'Interrupted',
  sending: 'Sending',
  receiving: 'Receiving',
  sendingFiles: 'Sending files...',
  receivingFiles: 'Receiving files...',
  transferred: 'Transferred',
  speed: 'Speed',
  timeRemaining: 'Time remaining',
  calculating: 'Calculating…',
  transferProgress: 'Transfer progress',
  safetyNumber: 'Safety number',
  safetyHint: 'Make sure this number matches on both devices.',
  expiresIn: 'Expires in',
  sessionExpiresIn: 'This session expires in',
  joinCode: 'Join Code',
  copyCode: 'Copy Code',
  copied: 'Copied',
  copyLink: 'Copy Link',
  copiedLink: 'Copied Link',
  showQr: 'Show QR',
  hideQr: 'Hide QR',
  scanToReceive: 'Scan to receive',
  joinTransfer: 'Join Transfer',
  joinHint: 'Enter the 6-digit code or paste the receiver link.',
  pasteLink: 'Paste receiver link',
  useQuickCode: 'Use 6-digit quick code',
  receiverLink: 'Receiver Link',
  codeFormat: 'Format: XXX-XXX',
  onlyNumbers: 'Only numbers are allowed',
  transferCodeLabel: '6-digit transfer code',
  cancel: 'Cancel',
  cancelTransfer: 'Cancel Transfer',
  approveSend: 'Approve & Send Files',
  decline: 'Decline',
  privacy: 'Privacy',
  terms: 'Terms',
  language: 'Language',
  endSession: 'End session now',
  waitingOtherDevice: 'Waiting for other device...',
  reconnecting: 'Reconnecting...',
  resuming: 'Resuming...',
  transferComplete: 'Transfer complete',
  filesReceived: 'Files Received',
  allFilesArrived: 'All files arrived successfully.',
  allFilesSent: 'All files were sent successfully.',
  download: 'Download',
  downloadAllZip: 'Download All as ZIP',
  saveShare: 'Save / Share',
  waitingApprovalHint: 'Waiting for the sender to approve this device...',
  largeFileWarning: 'Large file: the other device may need Chrome or a save folder to receive it. Keep both devices online until it finishes.',
  keepOpenHint: 'Keep this page open until the transfer finishes. If the other device goes offline, this page waits and resumes where it stopped.',
  codeValidHint: 'Codes stay valid for 10 minutes while this page is open.',
  tryAgain: 'Try Again',
  newTransfer: 'New Transfer'
} as const;

export type I18nKey = keyof typeof en;

const ur: Record<I18nKey, string> = {
  send: 'بھیجیں',
  receive: 'وصول کریں',
  history: 'ہسٹری',
  settings: 'ترتیبات',
  howToUse: 'استعمال کا طریقہ',
  sendFiles: 'فائلیں بھیجیں',
  receiveFiles: 'فائلیں وصول کریں',
  homeTitle: 'ڈیوائسز کے درمیان فائلیں اور متن شیئر کریں۔',
  homeSubtitle: 'سادہ کوڈ کے ساتھ فائلیں یا متن بھیجیں۔ نجی، محفوظ، اور ہر نیٹ ورک پر کام کرتا ہے۔',
  startTransfer: 'ٹرانسفر شروع کریں',
  privateSecure: 'نجی اور محفوظ',
  simpleCode: 'سادہ 6 ہندسوں کا کوڈ',
  worksAcross: 'ہر نیٹ ورک پر کام کرتا ہے',
  sendTitle: 'فائلیں اور متن بھیجیں',
  sendSubtitle: 'شیئر کرنے کے لیے فائلیں، فولڈر یا متن منتخب کریں۔',
  receiveInstead: 'اس کے بجائے وصول کریں',
  receiveTitle: 'فائلیں اور متن وصول کریں',
  receiveSubtitle: '6 ہندسوں کا کوڈ درج کریں یا وصول کرنے کا لنک کھولیں۔',
  sendInstead: 'اس کے بجائے بھیجیں',
  back: 'واپس',
  status: 'حالت',
  ready: 'تیار',
  selectingFiles: 'فائلیں منتخب ہو رہی ہیں',
  preparing: 'تیاری ہو رہی ہے',
  waitingForReceiver: 'وصول کرنے والے کا انتظار',
  joining: 'شامل ہو رہا ہے',
  connecting: 'کنیکٹ ہو رہا ہے',
  waitingForApproval: 'منظوری کا انتظار',
  transferring: 'ٹرانسفر ہو رہا ہے',
  completed: 'مکمل',
  declined: 'مسترد',
  cancelled: 'منسوخ',
  codeExpired: 'کوڈ ختم ہو گیا',
  interrupted: 'رک گیا',
  sending: 'بھیج رہا ہے',
  receiving: 'وصول ہو رہا ہے',
  sendingFiles: 'فائلیں بھیج رہا ہے...',
  receivingFiles: 'فائلیں وصول ہو رہی ہیں...',
  transferred: 'منتقل شدہ',
  speed: 'رفتار',
  timeRemaining: 'باقی وقت',
  calculating: 'حساب ہو رہا ہے…',
  transferProgress: 'ٹرانسفر کی پیش رفت',
  safetyNumber: 'حفاظتی نمبر',
  safetyHint: 'یقینی بنائیں کہ یہ نمبر دونوں ڈیوائسز پر ایک جیسا ہے۔',
  expiresIn: 'ختم ہونے میں',
  sessionExpiresIn: 'یہ سیشن ختم ہونے میں',
  joinCode: 'جوائن کوڈ',
  copyCode: 'کوڈ کاپی کریں',
  copied: 'کاپی ہو گیا',
  copyLink: 'لنک کاپی کریں',
  copiedLink: 'لنک کاپی ہو گیا',
  showQr: 'QR دکھائیں',
  hideQr: 'QR چھپائیں',
  scanToReceive: 'وصول کرنے کے لیے اسکین کریں',
  joinTransfer: 'ٹرانسفر میں شامل ہوں',
  joinHint: '6 ہندسوں کا کوڈ درج کریں یا وصول کرنے کا لنک لگائیں۔',
  pasteLink: 'وصول کرنے کا لنک لگائیں',
  useQuickCode: '6 ہندسوں کا کوڈ استعمال کریں',
  receiverLink: 'وصول کرنے کا لنک',
  codeFormat: 'فارمیٹ: XXX-XXX',
  onlyNumbers: 'صرف نمبر استعمال کریں',
  transferCodeLabel: '6 ہندسوں کا ٹرانسفر کوڈ',
  cancel: 'منسوخ کریں',
  cancelTransfer: 'ٹرانسفر منسوخ کریں',
  approveSend: 'منظور کریں اور بھیجیں',
  decline: 'مسترد کریں',
  privacy: 'پرائیویسی',
  terms: 'شرائط',
  language: 'زبان',
  endSession: 'سیشن ابھی ختم کریں',
  waitingOtherDevice: 'دوسری ڈیوائس کا انتظار...',
  reconnecting: 'دوبارہ کنیکٹ ہو رہا ہے...',
  resuming: 'وہیں سے جاری ہے...',
  transferComplete: 'ٹرانسفر مکمل',
  filesReceived: 'فائلیں موصول ہو گئیں',
  allFilesArrived: 'تمام فائلیں کامیابی سے پہنچ گئیں۔',
  allFilesSent: 'تمام فائلیں کامیابی سے بھیج دی گئیں۔',
  download: 'ڈاؤن لوڈ',
  downloadAllZip: 'سب ZIP میں ڈاؤن لوڈ کریں',
  saveShare: 'محفوظ / شیئر کریں',
  waitingApprovalHint: 'بھیجنے والے کی منظوری کا انتظار...',
  largeFileWarning: 'بڑی فائل: دوسری ڈیوائس کو Chrome یا سیو فولڈر درکار ہو سکتا ہے۔ مکمل ہونے تک دونوں ڈیوائسز آن لائن رکھیں۔',
  keepOpenHint: 'ٹرانسفر مکمل ہونے تک یہ صفحہ کھلا رکھیں۔ اگر دوسری ڈیوائس آف لائن ہو جائے تو یہ صفحہ انتظار کر کے وہیں سے جاری کرے گا۔',
  codeValidHint: 'کوڈ اس صفحے کے کھلے رہنے تک 10 منٹ درست رہتا ہے۔',
  tryAgain: 'دوبارہ کوشش کریں',
  newTransfer: 'نیا ٹرانسفر'
};

const roman: Record<I18nKey, string> = {
  send: 'Bhejein',
  receive: 'Receive karein',
  history: 'History',
  settings: 'Settings',
  howToUse: 'Istemaal ka tareeqa',
  sendFiles: 'Files bhejein',
  receiveFiles: 'Files receive karein',
  homeTitle: 'Devices ke darmiyan files aur text share karein.',
  homeSubtitle: 'Simple code ke saath files ya text bhejein. Private, secure, aur har network par kaam karta hai.',
  startTransfer: 'Transfer shuru karein',
  privateSecure: 'Private aur secure',
  simpleCode: 'Simple 6-digit code',
  worksAcross: 'Har network par kaam karta hai',
  sendTitle: 'Files aur Text Bhejein',
  sendSubtitle: 'Share karne ke liye files, folder, ya text select karein.',
  receiveInstead: 'Is ke bajaye receive karein',
  receiveTitle: 'Files aur Text Receive Karein',
  receiveSubtitle: '6-digit code likhein ya receiver link kholein.',
  sendInstead: 'Is ke bajaye bhejein',
  back: 'Wapas',
  status: 'Status',
  ready: 'Tayyar',
  selectingFiles: 'Files select ho rahi hain',
  preparing: 'Tayyari ho rahi hai',
  waitingForReceiver: 'Receiver ka intezaar',
  joining: 'Join ho raha hai',
  connecting: 'Connect ho raha hai',
  waitingForApproval: 'Approval ka intezaar',
  transferring: 'Transfer ho raha hai',
  completed: 'Mukammal',
  declined: 'Decline ho gaya',
  cancelled: 'Cancel ho gaya',
  codeExpired: 'Code khatam ho gaya',
  interrupted: 'Ruk gaya',
  sending: 'Bhej raha hai',
  receiving: 'Receive ho raha hai',
  sendingFiles: 'Files bhej raha hai...',
  receivingFiles: 'Files receive ho rahi hain...',
  transferred: 'Transfer shuda',
  speed: 'Speed',
  timeRemaining: 'Baqi waqt',
  calculating: 'Hisaab ho raha hai…',
  transferProgress: 'Transfer progress',
  safetyNumber: 'Safety number',
  safetyHint: 'Yaqeeni banayein ke ye number dono devices par aik jaisa hai.',
  expiresIn: 'Khatam honay mein',
  sessionExpiresIn: 'Ye session khatam honay mein',
  joinCode: 'Join Code',
  copyCode: 'Code copy karein',
  copied: 'Copy ho gaya',
  copyLink: 'Link copy karein',
  copiedLink: 'Link copy ho gaya',
  showQr: 'QR dikhayein',
  hideQr: 'QR chhupayein',
  scanToReceive: 'Receive karne ke liye scan karein',
  joinTransfer: 'Transfer join karein',
  joinHint: '6-digit code likhein ya receiver link paste karein.',
  pasteLink: 'Receiver link paste karein',
  useQuickCode: '6-digit code istemaal karein',
  receiverLink: 'Receiver Link',
  codeFormat: 'Format: XXX-XXX',
  onlyNumbers: 'Sirf numbers istemaal karein',
  transferCodeLabel: '6-digit transfer code',
  cancel: 'Cancel karein',
  cancelTransfer: 'Transfer cancel karein',
  approveSend: 'Approve karein aur bhejein',
  decline: 'Decline karein',
  privacy: 'Privacy',
  terms: 'Terms',
  language: 'Language',
  endSession: 'Session abhi khatam karein',
  waitingOtherDevice: 'Doosri device ka intezaar...',
  reconnecting: 'Dobara connect ho raha hai...',
  resuming: 'Wahin se jaari hai...',
  transferComplete: 'Transfer mukammal',
  filesReceived: 'Files mil gayi',
  allFilesArrived: 'Saari files kamyabi se pohanch gayi.',
  allFilesSent: 'Saari files kamyabi se bhej di gayi.',
  download: 'Download',
  downloadAllZip: 'Sab ZIP mein download karein',
  saveShare: 'Save / Share karein',
  waitingApprovalHint: 'Sender ki approval ka intezaar...',
  largeFileWarning: 'Bari file: doosri device ko Chrome ya save folder chahiye ho sakta hai. Mukammal honay tak dono devices online rakhein.',
  keepOpenHint: 'Transfer mukammal honay tak ye page khula rakhein. Agar doosri device offline ho jaye to ye page intezaar kar ke wahin se jaari karega.',
  codeValidHint: 'Code is page ke khulay rehnay tak 10 minute durust rehta hai.',
  tryAgain: 'Dobara koshish karein',
  newTransfer: 'Naya Transfer'
};

export const STRINGS: Record<Language, Record<I18nKey, string>> = { en, ur, roman };

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'ur' || value === 'roman';
}

export function readLanguage(): Language {
  try {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (isLanguage(saved)) return saved;
  } catch {
    // storage unavailable: English default
  }
  return 'en';
}

export function saveLanguage(language: Language): void {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // persistence is best-effort; the in-page switch still applies
  }
  document.documentElement.lang = language === 'ur' ? 'ur' : 'en';
  document.documentElement.dir = language === 'ur' ? 'rtl' : 'ltr';
  window.dispatchEvent(new CustomEvent(LANGUAGE_CHANGE_EVENT, { detail: language }));
}

export function translate(language: Language, key: I18nKey): string {
  return STRINGS[language][key] ?? STRINGS.en[key];
}

/** Current language + translator; re-renders when the toggle changes it. */
export function useLanguage(): { language: Language; t: (key: I18nKey) => string } {
  const [language, setLanguage] = useState<Language>('en');
  useEffect(() => {
    setLanguage(readLanguage());
    const onChange = (event: Event) => {
      const next = (event as CustomEvent<Language>).detail;
      if (isLanguage(next)) setLanguage(next);
    };
    window.addEventListener(LANGUAGE_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(LANGUAGE_CHANGE_EVENT, onChange);
  }, []);
  return { language, t: (key) => translate(language, key) };
}
