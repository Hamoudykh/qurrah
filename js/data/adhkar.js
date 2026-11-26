// Short adhkar that can be sent to family with one tap. Each has its hadith source (sunnah.com
// numbering, checked against sunnah.com). The note restates what the hadith says, nothing more.
import { h } from './refs.js';

export const ADHKAR = [
  {
    id: 'subhan-bihamdih',
    ar: 'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ',
    meaning: { en: 'Glory be to Allah and praise be to Him', he: 'שבח לאללה ותהילה לו' },
    note: {
      ar: 'من قالها مئة مرة في يوم حُطّت خطاياه وإن كانت مثل زبد البحر.',
      en: 'Whoever says it 100 times a day has his sins wiped away, even if they were like the foam of the sea.',
      he: 'מי שאומר זאת 100 פעמים ביום — נמחקים חטאיו, גם אם היו כקצף הים.',
    },
    ref: h('bukhari', '6405'),
  },
  {
    id: 'hawqala',
    ar: 'لَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِاللَّهِ',
    meaning: { en: 'There is no might and no power except with Allah', he: 'אין כוח ואין עוצמה אלא באללה' },
    note: { ar: 'كنز من كنوز الجنة.', en: 'A treasure from the treasures of Paradise.', he: 'אוצר מאוצרות גן העדן.' },
    ref: h('bukhari', '4205'),
  },
  {
    id: 'four',
    ar: 'سُبْحَانَ اللَّهِ، وَالْحَمْدُ لِلَّهِ، وَلَا إِلَهَ إِلَّا اللَّهُ، وَاللَّهُ أَكْبَرُ',
    meaning: { en: 'Glory be to Allah, praise be to Allah, there is no god but Allah, Allah is the Greatest', he: 'שבח לאללה, התהילה לאללה, אין אל מלבד אללה, אללה הגדול' },
    note: { ar: 'أحبّ الكلام إلى الله أربع.', en: 'The four phrases most beloved to Allah.', he: 'ארבעת המשפטים האהובים ביותר על אללה.' },
    ref: h('muslim', '2137'),
  },
  {
    id: 'istighfar',
    ar: 'أَسْتَغْفِرُ اللَّهَ وَأَتُوبُ إِلَيْهِ',
    meaning: { en: 'I seek Allah’s forgiveness and turn to Him in repentance', he: 'אני מבקש את מחילת אללה ושב אליו' },
    note: {
      ar: 'كان النبي ﷺ يستغفر الله ويتوب إليه في اليوم أكثر من سبعين مرة.',
      en: 'The Prophet ﷺ sought Allah’s forgiveness and repented to Him more than seventy times a day.',
      he: 'הנביא ﷺ ביקש את מחילת אללה ושב אליו יותר משבעים פעם ביום.',
    },
    ref: h('bukhari', '6307'),
  },
  {
    id: 'salawat',
    ar: 'اللَّهُمَّ صَلِّ عَلَى مُحَمَّدٍ',
    meaning: { en: 'O Allah, send blessings upon Muhammad', he: 'אללה, ברך את מוחמד' },
    note: {
      ar: 'من صلّى على النبي ﷺ واحدة صلّى الله عليه بها عشرًا.',
      en: 'Whoever sends blessings upon the Prophet ﷺ once, Allah sends blessings upon him ten times.',
      he: 'מי שמברך את הנביא ﷺ פעם אחת — אללה מברך אותו עשר פעמים.',
    },
    ref: h('muslim', '408'),
  },
  {
    id: 'tahlil',
    ar: 'لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ، وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ',
    meaning: { en: 'There is no god but Allah alone, without partner; His is the dominion and His the praise, and He has power over all things', he: 'אין אל מלבד אללה לבדו, אין לו שותף; לו המלכות ולו התהילה, והוא כל יכול' },
    note: {
      ar: 'من قالها مئة مرة في يوم كانت له عدل عشر رقاب، وكُتبت له مئة حسنة، ومُحيت عنه مئة سيئة.',
      en: 'Said 100 times a day: like freeing ten slaves, 100 good deeds are written and 100 bad deeds erased.',
      he: 'מי שאומר זאת 100 פעמים ביום — כשחרור עשרה עבדים, נכתבים לו 100 מעשים טובים ונמחקים 100 רעים.',
    },
    ref: h('bukhari', '6403'),
  },
];

export const dhikrById = (id) => ADHKAR.find((d) => d.id === id) || null;
