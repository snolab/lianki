import { t, type DeclarationContent } from "intlayer";

/**
 * Headings for `/troubleshooting`.
 *
 * The check rows themselves are English inline, matching `/data`'s dense
 * micro-copy: they are diagnostic strings meant to be pasted into a bug report
 * verbatim, and a translated report is harder for whoever reads it. What a
 * visitor needs to understand before acting lives here and is translated.
 */
const troubleshootingPageContent = {
  key: "troubleshooting-page",
  content: {
    metadata: {
      title: t({
        en: "Troubleshooting — Lianki",
        zh: "故障排查 — 炼記",
        hi: "समस्या निवारण — लियांकी",
        es: "Solución de problemas — Lianki",
        fr: "Dépannage — Lianki",
        ar: "استكشاف الأخطاء — Lianki",
        bn: "সমস্যা সমাধান — Lianki",
        pt: "Solução de problemas — Lianki",
        ru: "Диагностика — Lianki",
        ur: "مسائل کا حل — Lianki",
        id: "Pemecahan masalah — Lianki",
        de: "Fehlerbehebung — Lianki",
        ja: "トラブルシューティング — Lianki",
        sw: "Utatuzi wa matatizo — Lianki",
        mr: "समस्यानिवारण — Lianki",
        ko: "문제 해결 — Lianki",
      }),
      description: t({
        en: "Check whether the Lianki userscript is installed, running, up to date and syncing.",
        zh: "检查 Lianki 用户脚本是否已安装、正在运行、为最新版本并正常同步。",
        hi: "जाँचें कि Lianki यूज़रस्क्रिप्ट इंस्टॉल है, चल रही है, अद्यतन है और सिंक हो रही है।",
        es: "Comprueba si el userscript de Lianki está instalado, en ejecución, actualizado y sincronizando.",
        fr: "Vérifiez si le userscript Lianki est installé, actif, à jour et synchronisé.",
        ar: "تحقق مما إذا كان برنامج Lianki مثبتًا وقيد التشغيل ومحدثًا ويتزامن.",
        bn: "Lianki ইউজারস্ক্রিপ্ট ইনস্টল আছে, চলছে, হালনাগাদ এবং সিঙ্ক হচ্ছে কিনা দেখুন।",
        pt: "Verifique se o userscript do Lianki está instalado, em execução, atualizado e sincronizando.",
        ru: "Проверьте, установлен ли скрипт Lianki, работает ли он, обновлён и синхронизируется.",
        ur: "جانچیں کہ Lianki یوزر اسکرپٹ انسٹال، فعال، اپ ٹو ڈیٹ اور سنک ہو رہی ہے۔",
        id: "Periksa apakah userscript Lianki terpasang, berjalan, terbaru, dan tersinkron.",
        de: "Prüfen Sie, ob das Lianki-Userscript installiert, aktiv, aktuell und synchron ist.",
        ja: "Lianki のユーザースクリプトが入っていて、動作し、最新で、同期しているかを確認します。",
        sw: "Angalia kama userscript ya Lianki imewekwa, inafanya kazi, ni ya hivi punde, na inasawazisha.",
        mr: "Lianki युजरस्क्रिप्ट स्थापित आहे, चालू आहे, अद्ययावत आहे आणि सिंक होत आहे का ते तपासा.",
        ko: "Lianki 사용자 스크립트가 설치·실행·최신 상태이며 동기화되는지 확인합니다.",
      }),
    },
    heading: t({
      en: "Troubleshooting",
      zh: "故障排查",
      hi: "समस्या निवारण",
      es: "Solución de problemas",
      fr: "Dépannage",
      ar: "استكشاف الأخطاء",
      bn: "সমস্যা সমাধান",
      pt: "Solução de problemas",
      ru: "Диагностика",
      ur: "مسائل کا حل",
      id: "Pemecahan masalah",
      de: "Fehlerbehebung",
      ja: "トラブルシューティング",
      sw: "Utatuzi wa matatizo",
      mr: "समस्यानिवारण",
      ko: "문제 해결",
    }),
    intro: t({
      en: "These checks run in this browser. Nothing is sent anywhere — copy the report yourself if you want to share it.",
      zh: "这些检查在当前浏览器中运行。不会上传任何内容——如需分享，请自行复制报告。",
      hi: "ये जाँचें इसी ब्राउज़र में चलती हैं। कुछ भी कहीं नहीं भेजा जाता — साझा करना हो तो रिपोर्ट स्वयं कॉपी करें।",
      es: "Estas comprobaciones se ejecutan en este navegador. No se envía nada: copia el informe tú mismo si quieres compartirlo.",
      fr: "Ces vérifications s'exécutent dans ce navigateur. Rien n'est envoyé — copiez le rapport vous-même pour le partager.",
      ar: "تُجرى هذه الفحوص في هذا المتصفح. لا يُرسل أي شيء — انسخ التقرير بنفسك إذا أردت مشاركته.",
      bn: "এই পরীক্ষাগুলি এই ব্রাউজারেই চলে। কিছুই কোথাও পাঠানো হয় না — শেয়ার করতে চাইলে রিপোর্টটি নিজে কপি করুন।",
      pt: "Estas verificações rodam neste navegador. Nada é enviado — copie o relatório se quiser compartilhá-lo.",
      ru: "Проверки выполняются в этом браузере. Ничего не отправляется — скопируйте отчёт сами, если хотите им поделиться.",
      ur: "یہ جانچیں اسی براؤزر میں چلتی ہیں۔ کچھ بھی کہیں نہیں بھیجا جاتا — شیئر کرنا ہو تو رپورٹ خود کاپی کریں۔",
      id: "Pemeriksaan ini berjalan di browser ini. Tidak ada yang dikirim — salin sendiri laporannya jika ingin membagikannya.",
      de: "Diese Prüfungen laufen in diesem Browser. Es wird nichts gesendet — kopieren Sie den Bericht selbst, wenn Sie ihn teilen möchten.",
      ja: "これらのチェックはこのブラウザー内で実行されます。送信は行いません。共有したい場合はレポートをコピーしてください。",
      sw: "Ukaguzi huu unafanyika kwenye kivinjari hiki. Hakuna kinachotumwa — nakili ripoti mwenyewe ukitaka kuishiriki.",
      mr: "ही तपासणी या ब्राउझरमध्येच चालते. काहीही पाठवले जात नाही — शेअर करायचे असल्यास अहवाल स्वतः कॉपी करा.",
      ko: "이 검사는 이 브라우저에서 실행됩니다. 아무것도 전송되지 않으니, 공유하려면 보고서를 직접 복사하세요.",
    }),
  },
} satisfies DeclarationContent;

export default troubleshootingPageContent;
