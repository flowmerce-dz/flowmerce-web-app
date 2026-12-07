// lib/telegram/i18n.ts — Flowmerce
//
// Textes du menu interactif du bot, dans UNE langue : celle choisie avec 🌐,
// sinon celle de l'application Telegram (arabe, anglais, français ; toute
// autre langue → français). Les notifications, elles, restent en trois
// langues (lib/telegram/messages.ts).

export type BotLang = 'ar' | 'en' | 'fr'

export const BOT_LANGS: BotLang[] = ['ar', 'en', 'fr']

export function isBotLang(v: unknown): v is BotLang {
  return v === 'ar' || v === 'en' || v === 'fr'
}

/** Choix explicite d'abord, puis la langue de l'application Telegram. */
export function resolveLang(override: string | null | undefined, telegramLanguageCode: string | null | undefined): BotLang {
  if (isBotLang(override)) return override
  const code = telegramLanguageCode?.toLowerCase().split(/[-_]/)[0]
  return isBotLang(code) ? code : 'fr'
}

type Dict = {
  menuTitle:      string
  menuHint:       string
  vendorSection:  (shop: string) => string
  customerSection: string
  searchHint:     string

  btnMyReturns:   string
  btnPending:     string
  btnSummary:     string
  btnDashboard:   string
  btnSettings:    string
  btnLanguage:    string
  btnBack:        string
  btnHome:        string
  btnReview:      string

  notLinked:      string
  unavailable:    string

  myReturnsTitle: string
  myReturnsCounts: (total: number, open: number, done: number) => string
  myReturnsEmpty: string
  page:           (n: number, of: number) => string

  stepReceived:   string
  stepReview:     string
  stepDecision:   string
  decisionLabel:  string
  shopMessage:    string
  /** Opération logistique chez le transporteur (fiche de suivi client). */
  logisticsLabel: string
  logisticsStatus: Record<'CREATED' | 'IN_PROGRESS' | 'REPAIR_RETURNED' | 'COMPLETED' | 'FAILED', string>
  trackingLabel:  string

  pendingTitle:   (shop: string) => string
  pendingCount:   (n: number) => string
  pendingEmpty:   string
  ageToday:       string
  age:            (days: number) => string
  ai:             string

  customer:       string
  product:        string
  reason:         string
  request:        string
  status:         string
  receivedAt:     string
  aiPending:      string
  statuses:       Record<'PENDING' | 'IN_PROGRESS' | 'APPROVED' | 'REJECTED', string>

  summaryTitle:   Record<'d' | 'w' | 'm', string>
  periodTab:      Record<'d' | 'w' | 'm', string>
  received:       string
  approved:       string
  rejected:       string
  pendingNow:     string
  topReason:      string
  topProduct:     string
  summaryEmpty:   string

  settingsTitle:  string
  pausedUntil:    (when: string) => string
  active:         string
  pauseHint:      string
  btnPause1h:     string
  btnPauseTomorrow: string
  btnResume:      string
  morningOn:      string
  morningOff:     string
  morningHint:    string
  btnMorningEnable:  string
  btnMorningDisable: string

  languageTitle:  string
  languageAuto:   string

  searchNone:     (q: string) => string
}

const fr: Dict = {
  menuTitle:       '🏠 <b>Menu Flowmerce</b>',
  menuHint:        'Choisissez une option ci-dessous.',
  vendorSection:   (shop) => `🏪 Boutique : <b>${shop}</b>`,
  customerSection: '📦 Suivi de vos réclamations',
  searchHint:      '💡 Astuce : envoyez un numéro de commande pour retrouver sa réclamation.',

  btnMyReturns: '📦 Mes retours',
  btnPending:   '📥 En attente',
  btnSummary:   '📊 Résumé',
  btnDashboard: '🔗 Tableau de bord',
  btnSettings:  '⚙️ Réglages',
  btnLanguage:  '🌐 Langue',
  btnBack:      '◀ Retour',
  btnHome:      '🏠 Menu',
  btnReview:    '🔗 Examiner',

  notLinked:   'Ce compte Telegram n’est relié à aucun compte Flowmerce.',
  unavailable: 'Cette réclamation n’est pas disponible.',

  myReturnsTitle:  '📦 <b>Mes retours</b>',
  myReturnsCounts: (t, o, d) => `Réclamations : ${t} · En cours : ${o} · Traitées : ${d}`,
  myReturnsEmpty:  'Aucune réclamation pour le moment.',
  page:            (n, of) => `Page ${n}/${of}`,

  stepReceived: 'Reçue',
  stepReview:   'En examen',
  stepDecision: 'Décision',
  decisionLabel: 'Décision',
  shopMessage:  'Message de la boutique',
  logisticsLabel: 'Livraison',
  logisticsStatus: {
    CREATED:         'Opération créée',
    IN_PROGRESS:     'En cours',
    REPAIR_RETURNED: 'Produit reçu par la boutique',
    COMPLETED:       'Terminée',
    FAILED:          'Livraison non aboutie',
  },
  trackingLabel: 'N° de suivi',

  pendingTitle: (shop) => `📥 <b>En attente</b> · ${shop}`,
  pendingCount: (n) => `À traiter : <b>${n}</b> — les plus anciennes d’abord.`,
  pendingEmpty: '✨ Aucune réclamation en attente. Bravo !',
  ageToday:     'auj.',
  age:          (d) => `${d} j`,
  ai:           'IA',

  customer:   'Client',
  product:    'Produit',
  reason:     'Motif',
  request:    'Demande',
  status:     'Statut',
  receivedAt: 'Reçue le',
  aiPending:  'analyse en attente',
  statuses:   { PENDING: 'En attente', IN_PROGRESS: 'En cours', APPROVED: 'Acceptée', REJECTED: 'Refusée' },

  summaryTitle: { d: 'Aujourd’hui', w: '7 derniers jours', m: '30 derniers jours' },
  periodTab:    { d: 'Aujourd’hui', w: '7 jours', m: '30 jours' },
  received:     'Reçues',
  approved:     'Acceptées',
  rejected:     'Refusées',
  pendingNow:   'En attente',
  topReason:    'Motif n°1',
  topProduct:   'Produit le plus retourné',
  summaryEmpty: 'Aucune réclamation sur cette période.',

  settingsTitle:    '⚙️ <b>Réglages</b>',
  pausedUntil:      (w) => `⏸ Notifications en pause jusqu’au ${w}.`,
  active:           '🔔 Notifications actives.',
  pauseHint:        'Pendant une pause, les nouvelles réclamations ne vous sont pas envoyées. Le menu reste disponible.',
  btnPause1h:       '⏸ Pause 1 h',
  btnPauseTomorrow: '⏸ Jusqu’à demain 8 h',
  btnResume:        '▶️ Reprendre',
  morningOn:        '🌅 Résumé du matin : activé',
  morningOff:       '🌅 Résumé du matin : désactivé',
  morningHint:      'Chaque jour à 9 h : les réclamations de la veille et celles en attente.',
  btnMorningEnable:  '🌅 Activer le résumé du matin',
  btnMorningDisable: '🌅 Désactiver le résumé du matin',

  languageTitle: '🌐 <b>Langue du menu</b>\nLes notifications restent en trois langues.',
  languageAuto:  '🔄 Langue de Telegram',

  searchNone: (q) => `🔍 Aucune réclamation trouvée pour la commande « ${q} ».`,
}

const en: Dict = {
  menuTitle:       '🏠 <b>Flowmerce menu</b>',
  menuHint:        'Choose an option below.',
  vendorSection:   (shop) => `🏪 Shop: <b>${shop}</b>`,
  customerSection: '📦 Track your claims',
  searchHint:      '💡 Tip: send an order number to find its claim.',

  btnMyReturns: '📦 My returns',
  btnPending:   '📥 Pending',
  btnSummary:   '📊 Summary',
  btnDashboard: '🔗 Dashboard',
  btnSettings:  '⚙️ Settings',
  btnLanguage:  '🌐 Language',
  btnBack:      '◀ Back',
  btnHome:      '🏠 Menu',
  btnReview:    '🔗 Review',

  notLinked:   'This Telegram account is not connected to any Flowmerce account.',
  unavailable: 'This claim is not available.',

  myReturnsTitle:  '📦 <b>My returns</b>',
  myReturnsCounts: (t, o, d) => `Claims: ${t} · In progress: ${o} · Closed: ${d}`,
  myReturnsEmpty:  'No claims yet.',
  page:            (n, of) => `Page ${n}/${of}`,

  stepReceived: 'Received',
  stepReview:   'Under review',
  stepDecision: 'Decision',
  decisionLabel: 'Decision',
  shopMessage:  'Message from the shop',
  logisticsLabel: 'Delivery',
  logisticsStatus: {
    CREATED:         'Operation created',
    IN_PROGRESS:     'In progress',
    REPAIR_RETURNED: 'Product received by the shop',
    COMPLETED:       'Completed',
    FAILED:          'Delivery unsuccessful',
  },
  trackingLabel: 'Tracking number',

  pendingTitle: (shop) => `📥 <b>Pending</b> · ${shop}`,
  pendingCount: (n) => `To review: <b>${n}</b> — oldest first.`,
  pendingEmpty: '✨ No pending claims. Well done!',
  ageToday:     'today',
  age:          (d) => `${d}d`,
  ai:           'AI',

  customer:   'Customer',
  product:    'Product',
  reason:     'Reason',
  request:    'Requested',
  status:     'Status',
  receivedAt: 'Received',
  aiPending:  'analysis pending',
  statuses:   { PENDING: 'Pending', IN_PROGRESS: 'In progress', APPROVED: 'Approved', REJECTED: 'Rejected' },

  summaryTitle: { d: 'Today', w: 'Last 7 days', m: 'Last 30 days' },
  periodTab:    { d: 'Today', w: '7 days', m: '30 days' },
  received:     'Received',
  approved:     'Approved',
  rejected:     'Rejected',
  pendingNow:   'Pending',
  topReason:    'Top reason',
  topProduct:   'Most returned product',
  summaryEmpty: 'No claims in this period.',

  settingsTitle:    '⚙️ <b>Settings</b>',
  pausedUntil:      (w) => `⏸ Notifications paused until ${w}.`,
  active:           '🔔 Notifications are on.',
  pauseHint:        'During a pause, new claims are not sent to you. The menu stays available.',
  btnPause1h:       '⏸ Pause 1 h',
  btnPauseTomorrow: '⏸ Until tomorrow 8:00',
  btnResume:        '▶️ Resume',
  morningOn:        '🌅 Morning summary: on',
  morningOff:       '🌅 Morning summary: off',
  morningHint:      'Every day at 9:00: yesterday’s claims and those still pending.',
  btnMorningEnable:  '🌅 Turn on morning summary',
  btnMorningDisable: '🌅 Turn off morning summary',

  languageTitle: '🌐 <b>Menu language</b>\nNotifications stay in three languages.',
  languageAuto:  '🔄 Telegram language',

  searchNone: (q) => `🔍 No claim found for order “${q}”.`,
}

const ar: Dict = {
  menuTitle:       '🏠 <b>قائمة Flowmerce</b>',
  menuHint:        'اختاروا أحد الخيارات أدناه.',
  vendorSection:   (shop) => `🏪 المتجر: <b>${shop}</b>`,
  customerSection: '📦 متابعة مطالباتكم',
  searchHint:      '💡 نصيحة: أرسلوا رقم الطلب للعثور على مطالبته.',

  btnMyReturns: '📦 مرتجعاتي',
  btnPending:   '📥 قيد الانتظار',
  btnSummary:   '📊 ملخص',
  btnDashboard: '🔗 لوحة التحكم',
  btnSettings:  '⚙️ الإعدادات',
  btnLanguage:  '🌐 اللغة',
  btnBack:      'رجوع ▶',
  btnHome:      '🏠 القائمة',
  btnReview:    '🔗 مراجعة',

  notLinked:   'حساب Telegram هذا غير مربوط بأي حساب Flowmerce.',
  unavailable: 'هذه المطالبة غير متاحة.',

  myReturnsTitle:  '📦 <b>مرتجعاتي</b>',
  myReturnsCounts: (t, o, d) => `المطالبات: ${t} · قيد المعالجة: ${o} · مكتملة: ${d}`,
  myReturnsEmpty:  'لا توجد مطالبات حالياً.',
  page:            (n, of) => `الصفحة ${n}/${of}`,

  stepReceived: 'تم الاستلام',
  stepReview:   'قيد الدراسة',
  stepDecision: 'القرار',
  decisionLabel: 'القرار',
  shopMessage:  'رسالة المتجر',
  logisticsLabel: 'التوصيل',
  logisticsStatus: {
    CREATED:         'تم إنشاء العملية',
    IN_PROGRESS:     'قيد التنفيذ',
    REPAIR_RETURNED: 'استلم المتجر المنتج',
    COMPLETED:       'مكتملة',
    FAILED:          'لم يتم التوصيل',
  },
  trackingLabel: 'رقم التتبع',

  pendingTitle: (shop) => `📥 <b>قيد الانتظار</b> · ${shop}`,
  pendingCount: (n) => `للمعالجة: <b>${n}</b> — الأقدم أولاً.`,
  pendingEmpty: '✨ لا توجد مطالبات قيد الانتظار. أحسنتم!',
  ageToday:     'اليوم',
  age:          (d) => `${d} ي`,
  ai:           'الذكاء الاصطناعي',

  customer:   'العميل',
  product:    'المنتج',
  reason:     'السبب',
  request:    'الحل المطلوب',
  status:     'الحالة',
  receivedAt: 'تاريخ الاستلام',
  aiPending:  'قيد التحليل',
  statuses:   { PENDING: 'قيد الانتظار', IN_PROGRESS: 'قيد المعالجة', APPROVED: 'مقبولة', REJECTED: 'مرفوضة' },

  summaryTitle: { d: 'اليوم', w: 'آخر 7 أيام', m: 'آخر 30 يوماً' },
  periodTab:    { d: 'اليوم', w: '7 أيام', m: '30 يوماً' },
  received:     'المستلمة',
  approved:     'المقبولة',
  rejected:     'المرفوضة',
  pendingNow:   'قيد الانتظار',
  topReason:    'السبب الأول',
  topProduct:   'المنتج الأكثر إرجاعاً',
  summaryEmpty: 'لا توجد مطالبات في هذه الفترة.',

  settingsTitle:    '⚙️ <b>الإعدادات</b>',
  pausedUntil:      (w) => `⏸ الإشعارات متوقفة حتى ${w}.`,
  active:           '🔔 الإشعارات مفعّلة.',
  pauseHint:        'أثناء الإيقاف المؤقت لا تُرسل إليكم المطالبات الجديدة. تبقى القائمة متاحة.',
  btnPause1h:       '⏸ إيقاف ساعة',
  btnPauseTomorrow: '⏸ حتى الغد 8:00',
  btnResume:        '▶️ استئناف',
  morningOn:        '🌅 ملخص الصباح: مفعّل',
  morningOff:       '🌅 ملخص الصباح: معطّل',
  morningHint:      'كل يوم على الساعة 9:00: مطالبات الأمس والمطالبات قيد الانتظار.',
  btnMorningEnable:  '🌅 تفعيل ملخص الصباح',
  btnMorningDisable: '🌅 تعطيل ملخص الصباح',

  languageTitle: '🌐 <b>لغة القائمة</b>\nتبقى الإشعارات بثلاث لغات.',
  languageAuto:  '🔄 لغة Telegram',

  searchNone: (q) => `🔍 لم يتم العثور على مطالبة للطلب «${q}».`,
}

export const BOT_TEXT: Record<BotLang, Dict> = { ar, en, fr }

export const LANGUAGE_NAMES: Record<BotLang, string> = { ar: 'العربية', en: 'English', fr: 'Français' }
