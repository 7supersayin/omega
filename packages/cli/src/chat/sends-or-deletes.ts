/**
 * What asks all the same while a yes for a site in Omega's browser holds (page-yes.ts): a thing whose name says that it
 * sends, pays, publishes, agrees or deletes. The browser package knows such names in English for every program that uses
 * it (consequential-action.ts there); a chat in which a person gave one yes for many steps needs more of them, so these
 * count for the steps under that yes alone. A name nobody can read is no reason to go on.
 */
import { regExpExec, regExpTest } from "../own-fields.js";

/** What the browser found at the thing before it touches it. */
export interface FoundThing {
  readonly name: string;
  readonly names?: readonly string[];
  /** Enter in it can send what stands there. */
  readonly textEntry?: boolean;
  readonly formSubmitName?: string;
  readonly formSubmitNames?: readonly string[];
}
/** Why the thing is asked about too; undefined where the yes for the site is enough. `mode`: what the step does with it. */
export type StepRule = (found: FoundThing, mode: string) => string | undefined;

const listOf = (words: string): readonly string[] => words.split(/\s*\|\s*/u);
/** Whole words: what begins like them can mean something else. */
const WORDS = () =>
  listOf(
    // English, beside those of the browser package
    "pay|buy|(?<!in )(?<!out of )order(?! history\\s*$)(?! number\\s*$)(?! status\\s*$)(?! details\\s*$)|purchase|checkout|send|delete|remove|confirm|agree|subscribe|publish|(?<!blog )post(?! office\\s*$)|submit|approve|merge|transfer|cancel|share(?! price\\s*$)|reply|comment|invite|book|reserve|donate|withdraw|refund|deploy|erase|destroy|discard|deactivate|unsubscribe|revoke|block|report|terminate|bid|accept offer|sign up|log out|sign out|tweet|retweet|repost|release(?! notes?\\s*$)(?! history\\s*$)(?! date\\s*$)|go live|make public|sell|trade(?!-)|tip|deposit|redeem|swap|stake|mint|upgrade(?! guide\\s*$)|empty(?! state\\s*$)|reset(?! filters?\\s*$)(?! zoom\\s*$)(?! view\\s*$)(?! search\\s*$)(?! sort\\s*$)|uninstall|close account|grant|grant access|authorize|authorise|connect wallet|execute|run workflow|" +
      "(?:move to )?(?:trash|bin)|clear all|clear history|wipe|purge|truncate|drop table|overwrite|force push|continue to payment|add funds|add money|top up|(?:place )?bet|start (?:free )?trial|renew|rent|exchange(?! rates?\\s*$)|1-click|change plan|broadcast|announce|notify all|apply now|easy apply|request access|write a review|accept invitation|sign document|allow access|admit|make owner|add collaborator|create api key|generate token|link account|stop instance|shut ?down|reboot|restart|suspend|ban|kick|roll ?back|" +
      // German, Dutch
      "kaufen|kaufe|einkaufen|zahlen|senden|sende|absenden|schicken|abschicken|verschicken|posten|teilen|buchen|spenden|zustimmen|freigeben|einreichen|kündigen|abmelden|kopen|koop|betalen|verzenden|verstuur|versturen|plaatsen|delen|opzeggen|verkaufen|verkaufe|einzahlen|auszahlen|abheben|zurücksetzen|deinstallieren|autorisieren|zugriff gewähren|ausführen|upgraden|papierkorb leeren|konto schließen|verkopen|storten|resetten|autoriseren|uitvoeren|prullenbak legen|" +
      // French
      "payer|payez|acheter|achetez|commander|commandez|envoyer|envoyez|envoi|valider|validez|publier|publiez|partager|partagez|soumettre|réserver|réservez|effacer|effacez|accepter|acceptez|résilier|déconnexion|se déconnecter|vendre|vendez|déposer|retirer|réinitialiser|désinstaller|autoriser|exécuter|vider la corbeille|" +
      // Spanish, Portuguese, Italian
      "pagar|paga|comprar|compra|compre|pedir|pedido|enviar|envía|envia|envie|publicar|publica|publique|compartir|compartilhar|borrar|borra|apagar|excluir|aceptar|aceitar|suscribirse|assinar|inscrever|salir|sair|paga ora|compra ora|acquista|acquistare|ordina|ordinare|invia|inviare|pubblica|pubblicare|condividi|condividere|accetta|prenota|esci|vender|vende|depositar|retirar|canjear|restablecer|desinstalar|autorizar|ejecutar|vaciar papelera|redefinir|executar|esvaziar lixeira|sacar|resgatar|vendi|vendere|deposita|preleva|riscatta|reimposta|disinstalla|autorizza|esegui|svuota cestino|" +
      // Polish, Czech, Turkish, Swedish, Danish, Norwegian, Finnish, Hungarian, Romanian
      "kup|kupuję|zapłać|zamów|wyślij|usuń|opublikuj|zatwierdź|przelej|anuluj|udostępnij|koupit|zaplatit|objednat|odeslat|smazat|zrušit|öde|satın al|gönder|sil|kaldır|onayla|yayınla|paylaş|iptal|iptal et|köp|betala|skicka|ta bort|radera|dela|avbryt|avboka|køb|betal|slet|annuller|kjøp|slett|avbestill|osta|maksa|lähetä|poista|julkaise|peruuta|vásárlás|fizetés|küldés|törlés|közzététel|mégse|sprzedaj|wpłać|wypłać|zresetuj|odinstaluj|autoryzuj|wykonaj|opróżnij kosz|sıfırla|yetkilendir|çalıştır|cumpără|plătește|trimite|șterge|publică|anulează|" +
      // Indonesian, Vietnamese
      "bayar|beli|pesan|kirim|hapus|terbitkan|batal|batalkan|setujui|bagikan|mua|gửi|xóa|xoá|đăng|hủy|huỷ|thanh toán|đặt hàng|xác nhận|chia sẻ",
  );
/** Beginnings of words that all mean it. */
const BEGINNINGS = () =>
  listOf(
    "bestell|bezahl|überweis|veröffentlich|lösch|entfern|stornier|bestätig|genehmig|abonnier|verwijder|bevestig|publice|goedkeur|annule|supprim|confirm|approuv|annul|abonn|elimin|remov|aprob|aprov|apruebe|cancel|cancell|conferm|approv|trasfer|transfer|transfér|transfier|abbona|potwierd|potvrd|schvál|sipariş|abone|beställ|bestil|bekräft|bekræft|bekreft|publicer|publiser|godkänn|godkend|godkjenn|konfirm|konfirmasi|" +
      "оплат|оплач|купить|купи|заказ|отправ|удал|стереть|подтверд|опубликов|одобр|перевест|перевод|отмен|подпис|соглас|продат|продай|сброс|авториз|выполн|поделит|придбат|надіслат|видалит|скасуват|підтверд",
  );
/** Languages that write without blanks, or put small words in front. */
const INSIDE = () =>
  listOf(
    "支付|付款|购买|購買|下单|下單|订购|訂購|发送|發送|傳送|提交|删除|刪除|移除|清空|确认|確認|同意|订阅|訂閱|发布|發佈|發布|发表|發表|批准|合并|合併|转账|轉帳|轉賬|汇款|匯款|取消|注销|分享|预订|預訂|退出|出售|卖出|賣出|充值|提现|提現|兑换|兌換|重置|卸载|解除安裝|授权|授權|执行|執行|升级|升級|公开|打赏|" +
      "支払|購入|注文|送信|送る|削除|消去|購読|公開|投稿|承認|マージ|送金|振込|キャンセル|取り消|取消|解約|共有|予約|申し込|ログアウト|売却|入金|出金|交換|リセット|アンインストール|許可|実行|アップグレード|空にする|" +
      "결제|구매|주문|보내기|전송|삭제|제거|확인|동의|구독|게시|제출|승인|병합|이체|송금|취소|공유|예약|신청|해지|로그아웃|판매|입금|출금|교환|초기화|재설정|허용|실행|업그레이드|비우기|" +
      "ชำระ|จ่าย|ซื้อ|สั่ง|ส่ง|ลบ|ยืนยัน|ยกเลิก|โพสต์|เผยแพร่|อนุมัติ|โอน|แชร์|จอง|" +
      "ادفع|دفع|شراء|اشتر|اطلب|طلب|إرسال|ارسال|ارسل|أرسل|حذف|احذف|إزالة|تأكيد|نشر|انشر|موافق|تحويل|إلغاء|الغاء|اشتراك|مشاركة|احجز|پرداخت|خرید|تایید|انتشار|" +
      "תשלום|שלם|קנה|קנייה|הזמן|שלח|מחק|הסר|אישור|אשר|פרסם|העבר|בטל|שתף|" +
      "भुगतान|खरीद|ऑर्डर|भेज|हटा|मिटा|पुष्टि|प्रकाशित|स्वीकृ|स्थानांतर|रद्द|सदस्यता|साझा|পাঠান|মুছ|কিনুন|বাতিল|" +
      "πληρωμ|αγορ|παραγγελ|αποστολ|στείλ|διαγραφ|επιβεβαί|δημοσίευ|ακύρωσ|μεταφορ|κοινοποί",
  );
/** These say it when nothing else stands on a button; in a longer name, or over a field, they say something else. */
const WHOLE_NAME =
  /^\s*(?:forward|e-?mail|message|call|sign|allow|accept|i accept|connect|empty)\s*[!.…]*\s*$/iu;
const APART = String.raw`(?<![\p{L}\p{M}\p{N}_])`;
/** Made when the first name is looked at: most chats never open the browser. */
let namesIt: RegExp | undefined;
const pattern = (): RegExp =>
  (namesIt ??= new RegExp(
    `${APART}(?:${WORDS().join("|")})(?![\\p{L}\\p{M}\\p{N}_])|${APART}(?:${BEGINNINGS().join("|")})[\\p{L}\\p{M}]{0,20}|(?:${INSIDE().join("|")})`,
    "iu",
  ));
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;
/** A letter of a script that none of the lists above is written in. */
const UNKNOWN_LETTER =
  /[^\P{L}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}ー々]/u;

/** The words for these reasons on the card stand in page-on-card.ts. */
export const NO_NAME = "no name";
export const UNKNOWN_LANGUAGE = "name in an unknown language";
export const ENTER_SENDS = "enter can send";

/** The word in a name that says it, as the name has it. */
export const wordThatSays = (name: string): string | undefined =>
  regExpExec(pattern(), name.normalize("NFKC").slice(0, 400))?.[0]?.toLowerCase();

/** `isHere`: the site is on this very computer, where the person's own app has things without a name and texts that nobody gets. */
export const ruleOfStep =
  (isHere: boolean): StepRule =>
  ({ name, names = [], textEntry, formSubmitName = "", formSubmitNames = [] }, mode) => {
    const submits = mode === "control" ? [] : [formSubmitName, ...formSubmitNames];
    const own = mode === "form-submit" ? [] : [name, ...names];
    for (const one of [...own, ...submits]) {
      const isWhole =
        textEntry !== true && regExpTest(WHOLE_NAME, one.normalize("NFKC").slice(0, 400));
      const word = wordThatSays(one) ?? (isWhole ? one.trim().toLowerCase() : undefined);
      if (word !== undefined) return `name matches "${word}"`;
    }
    if (isHere) return undefined;
    if (textEntry === true) return mode === "form-submit" ? ENTER_SENDS : undefined;
    if (!own.some((one) => regExpTest(SAYS_SOMETHING, one))) return NO_NAME;
    return own.some((one) => regExpTest(UNKNOWN_LETTER, one)) ? UNKNOWN_LANGUAGE : undefined;
  };
