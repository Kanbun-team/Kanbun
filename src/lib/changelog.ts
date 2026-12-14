import type { Locale } from "@/lib/i18n";

/**
 * English is required; every other language is optional and falls back to
 * English, so a newly added UI language does not need old release notes.
 */
export type LocalizedText = { en: string } & Partial<Record<Exclude<Locale, "en">, string>>;

export interface ChangelogEntry {
  date: string;
  title: LocalizedText;
  items: LocalizedText[];
}

/** The text in the reader's language, or English with lang "en" when it has none. */
export interface ShownText {
  text: string;
  lang: Locale;
}

function localized(text: LocalizedText, locale: Locale): ShownText {
  const own = text[locale];
  return own ? { text: own, lang: locale } : { text: text.en, lang: "en" };
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    // Unreleased (v1.7, Phase 9): the release commit sets the date.
    date: "2026-12-07",
    title: {
      en: "Version 1.7", it: "Versione 1.7", pl: "Wersja 1.7", de: "Version 1.7", fr: "Version 1.7",
      es: "Versión 1.7", pt: "Versão 1.7", nl: "Versie 1.7", cs: "Verze 1.7", uk: "Версія 1.7", vi: "Phiên bản 1.7",
    },
    items: [
      {
        en: "Custom fields on the card: board owners tick Show on card for a field in board settings, and its value appears as a small pill on every card that has one, also on share links and offline. Up to three per card, then +N.",
        it: "Campi personalizzati sulla card: i proprietari della bacheca spuntano Mostra sulla card per un campo nelle impostazioni della bacheca e il suo valore compare come piccola etichetta su ogni card che lo ha, anche nei link di condivisione e offline. Fino a tre per card, poi +N.",
        pl: "Pola niestandardowe na karcie: właściciele tablicy zaznaczają Pokaż na karcie przy polu w ustawieniach tablicy, a jego wartość pojawia się jako mała etykieta na każdej karcie, która ją ma, także w linkach do udostępniania i offline. Do trzech na kartę, potem +N.",
        de: "Benutzerdefinierte Felder auf der Karte: Board-Eigentümer haken in den Board-Einstellungen Auf Karte zeigen für ein Feld an, und sein Wert erscheint als kleines Etikett auf jeder Karte, die einen hat, auch im Freigabelink und offline. Bis zu drei pro Karte, dann +N.",
        fr: "Champs personnalisés sur la carte : les propriétaires d'un tableau cochent Afficher sur la carte pour un champ dans les paramètres du tableau, et sa valeur apparaît en petite pastille sur chaque carte qui en a une, aussi sur les liens de partage et hors ligne. Jusqu'à trois par carte, puis +N.",
        es: "Campos personalizados en la tarjeta: los propietarios del tablero marcan Mostrar en la tarjeta para un campo en los ajustes del tablero, y su valor aparece como una pequeña etiqueta en cada tarjeta que lo tenga, también en los enlaces compartidos y sin conexión. Hasta tres por tarjeta, luego +N.",
        pt: "Campos personalizados no cartão: os donos do quadro marcam Mostrar no cartão para um campo nas configurações do quadro, e o valor aparece como uma pequena etiqueta em cada cartão que o tenha, também nos links de partilha e offline. Até três por cartão, depois +N.",
        nl: "Aangepaste velden op de kaart: bordeigenaren vinken Op kaart tonen aan voor een veld in de bordinstellingen, en de waarde verschijnt als klein label op elke kaart die er een heeft, ook via de deellink en offline. Tot drie per kaart, daarna +N.",
        cs: "Vlastní pole na kartě: vlastníci nástěnky zaškrtnou u pole v nastavení nástěnky Zobrazit na kartě a jeho hodnota se ukáže jako malý štítek na každé kartě, která ji má, i v odkazu pro sdílení a offline. Nejvýš tři na kartu, pak +N.",
        uk: "Власні поля на картці: власники дошки позначають Показувати на картці для поля в налаштуваннях дошки, і його значення з'являється маленькою міткою на кожній картці, де воно є, також за посиланням для поширення й офлайн. До трьох на картку, далі +N.",
        vi: "Trường tùy chỉnh trên thẻ: chủ bảng đánh dấu Hiện trên thẻ cho một trường trong cài đặt bảng, và giá trị của nó hiện thành nhãn nhỏ trên mọi thẻ có giá trị, cả trên liên kết chia sẻ và khi ngoại tuyến. Tối đa ba nhãn mỗi thẻ, sau đó là +N.",
      },
      {
        en: "CSV import with custom fields: columns fill the board's fields of the same name or new fields, and a board exported as CSV imports again with the same values. Values that do not fit a field are listed as warnings.",
        it: "Importazione CSV con campi personalizzati: le colonne riempiono i campi della bacheca con lo stesso nome o nuovi campi, e una bacheca esportata in CSV si reimporta con gli stessi valori. I valori non validi per un campo compaiono come avvisi.",
        pl: "Import CSV z polami niestandardowymi: kolumny wypełniają pola tablicy o tej samej nazwie albo nowe pola, a tablica wyeksportowana do CSV importuje się z powrotem z tymi samymi wartościami. Wartości niepasujące do pola są pokazane jako ostrzeżenia.",
        de: "CSV-Import mit benutzerdefinierten Feldern: Spalten füllen die gleichnamigen Felder des Boards oder neue Felder, und ein als CSV exportiertes Board lässt sich mit denselben Werten wieder importieren. Werte, die nicht zu einem Feld passen, erscheinen als Warnungen.",
        fr: "Import CSV avec champs personnalisés : les colonnes remplissent les champs du tableau de même nom ou de nouveaux champs, et un tableau exporté en CSV se réimporte avec les mêmes valeurs. Les valeurs qui ne conviennent pas à un champ apparaissent en avertissement.",
        es: "Importación CSV con campos personalizados: las columnas rellenan los campos del tablero con el mismo nombre o campos nuevos, y un tablero exportado como CSV se vuelve a importar con los mismos valores. Los valores que no encajan en un campo aparecen como avisos.",
        pt: "Importação CSV com campos personalizados: as colunas preenchem os campos do quadro com o mesmo nome ou campos novos, e um quadro exportado em CSV volta a ser importado com os mesmos valores. Os valores que não servem para um campo aparecem como avisos.",
        nl: "CSV-import met aangepaste velden: kolommen vullen de velden van het bord met dezelfde naam of nieuwe velden, en een als CSV geëxporteerd bord importeert weer met dezelfde waarden. Waarden die niet bij een veld passen, staan als waarschuwing in de lijst.",
        cs: "Import CSV s vlastními poli: sloupce vyplní pole nástěnky se stejným názvem nebo nová pole a nástěnka exportovaná do CSV se znovu naimportuje se stejnými hodnotami. Hodnoty, které se do pole nehodí, se ukážou jako upozornění.",
        uk: "Імпорт CSV із власними полями: колонки заповнюють поля дошки з такою самою назвою або нові поля, а дошка, експортована в CSV, імпортується знову з тими самими значеннями. Значення, що не підходять для поля, показано як попередження.",
        vi: "Nhập CSV với trường tùy chỉnh: các cột điền vào trường cùng tên của bảng hoặc trường mới, và bảng xuất ra CSV nhập lại được với cùng giá trị. Giá trị không hợp với trường được liệt kê thành cảnh báo.",
      },
      {
        en: "Custom fields in the REST API: scripts can add, rename, reorder and delete a board's fields and their dropdown options, and list cards by field value, such as every card with Size Large or an estimate of at least 3.",
        it: "Campi personalizzati nella REST API: gli script possono aggiungere, rinominare, riordinare ed eliminare i campi di una bacheca e le opzioni dei menu, e trovare le card per valore di un campo, per esempio tutte quelle con Taglia Grande o una stima di almeno 3.",
        pl: "Pola niestandardowe w REST API: skrypty mogą dodawać, zmieniać nazwy, kolejność i usuwać pola tablicy oraz opcje list, a także wyszukiwać karty według wartości pola, na przykład wszystkie z rozmiarem Duży albo szacunkiem co najmniej 3.",
        de: "Benutzerdefinierte Felder in der REST-API: Skripte können die Felder eines Boards und ihre Auswahloptionen anlegen, umbenennen, umsortieren und löschen und Karten nach Feldwerten auflisten, etwa alle mit Größe Groß oder einer Schätzung von mindestens 3.",
        fr: "Champs personnalisés dans l'API REST : les scripts peuvent ajouter, renommer, réordonner et supprimer les champs d'un tableau et leurs options de liste, et lister les cartes par valeur de champ, par exemple toutes celles de taille Grande ou estimées à au moins 3.",
        es: "Campos personalizados en la API REST: los scripts pueden añadir, renombrar, reordenar y eliminar los campos de un tablero y sus opciones de lista, y listar tarjetas por el valor de un campo, por ejemplo todas las de tamaño Grande o con una estimación de al menos 3.",
        pt: "Campos personalizados na API REST: os scripts podem adicionar, renomear, reordenar e eliminar os campos de um quadro e as opções das listas, e listar cartões pelo valor de um campo, por exemplo todos com Tamanho Grande ou uma estimativa de pelo menos 3.",
        nl: "Aangepaste velden in de REST-API: scripts kunnen de velden van een bord en hun keuzes toevoegen, hernoemen, herordenen en verwijderen, en kaarten op veldwaarde opvragen, zoals alle kaarten met maat Groot of een schatting van minstens 3.",
        cs: "Vlastní pole v REST API: skripty mohou přidávat, přejmenovávat, řadit a mazat pole nástěnky a možnosti seznamů a vypsat karty podle hodnoty pole, třeba všechny s velikostí Velká nebo s odhadem aspoň 3.",
        uk: "Власні поля в REST API: скрипти можуть додавати, перейменовувати, упорядковувати й видаляти поля дошки та варіанти списків, а також шукати картки за значенням поля, наприклад усі з розміром Великий або з оцінкою щонайменше 3.",
        vi: "Trường tùy chỉnh trong REST API: script có thể thêm, đổi tên, sắp xếp và xóa các trường của bảng cùng lựa chọn của chúng, và liệt kê thẻ theo giá trị trường, chẳng hạn mọi thẻ có Kích cỡ Lớn hoặc ước lượng ít nhất 3.",
      },
      {
        en: "Time tracking: give a card an estimate, log time by hand or with a timer in the card panel, and see the time spent against the estimate as a small pill on the card. Each person has one timer: starting it on a card stops it on the last one.",
        it: "Monitoraggio del tempo: dai a una card una stima, registra il tempo a mano o con un timer nel pannello della card e vedi il tempo impiegato rispetto alla stima come piccola etichetta sulla card. Ognuno ha un solo timer: avviarlo su una card lo ferma sulla precedente.",
        pl: "Śledzenie czasu: nadaj karcie szacunek, zapisuj czas ręcznie lub stoperem w panelu karty i zobacz spędzony czas wobec szacunku jako małą etykietę na karcie. Każdy ma jeden stoper: uruchomienie go na karcie zatrzymuje go na poprzedniej.",
        de: "Zeiterfassung: Gib einer Karte eine Schätzung, erfasse Zeit von Hand oder mit einem Timer im Kartenbereich und sieh die erfasste Zeit gegenüber der Schätzung als kleines Etikett auf der Karte. Jede Person hat einen Timer: Startest du ihn auf einer Karte, stoppt er auf der vorherigen.",
        fr: "Suivi du temps : donne une estimation à une carte, saisis le temps à la main ou avec un minuteur dans le panneau de la carte, et vois le temps passé face à l'estimation en petite pastille sur la carte. Chacun a un seul minuteur : le démarrer sur une carte l'arrête sur la précédente.",
        es: "Control de tiempo: pon una estimación a una tarjeta, registra tiempo a mano o con un temporizador en el panel de la tarjeta y ve el tiempo dedicado frente a la estimación como una pequeña etiqueta en la tarjeta. Cada persona tiene un temporizador: iniciarlo en una tarjeta lo detiene en la anterior.",
        pt: "Controle de tempo: dê uma estimativa a um cartão, registre tempo à mão ou com um cronômetro no painel do cartão e veja o tempo gasto em relação à estimativa como uma pequena etiqueta no cartão. Cada pessoa tem um cronômetro: iniciá-lo em um cartão o para no anterior.",
        nl: "Tijdregistratie: geef een kaart een schatting, schrijf tijd met de hand of met een timer in het kaartpaneel en zie de bestede tijd tegenover de schatting als klein label op de kaart. Iedereen heeft één timer: start je hem op een kaart, dan stopt hij op de vorige.",
        cs: "Sledování času: dej kartě odhad, zapisuj čas ručně nebo stopkami v panelu karty a uvidíš strávený čas proti odhadu jako malý štítek na kartě. Každý má jedny stopky: spuštěním na kartě se zastaví na té předchozí.",
        uk: "Облік часу: задай картці оцінку, записуй час вручну або таймером на панелі картки й бач витрачений час проти оцінки маленькою міткою на картці. У кожного один таймер: запуск на картці зупиняє його на попередній.",
        vi: "Theo dõi thời gian: đặt ước tính cho thẻ, ghi thời gian thủ công hoặc bằng bộ hẹn giờ trong bảng thẻ, và xem thời gian đã dùng so với ước tính dưới dạng nhãn nhỏ trên thẻ. Mỗi người có một bộ hẹn giờ: bắt đầu trên một thẻ sẽ dừng nó ở thẻ trước.",
      },
      {
        en: "Time totals: the list view has a sortable Time column with a total, the board's Insights page sums time by column and by person, and CSV and JSON exports carry estimates and time spent.",
        it: "Totali del tempo: la vista elenco ha una colonna Tempo ordinabile con il totale, la pagina Analisi della bacheca somma il tempo per colonna e per persona, e le esportazioni CSV e JSON includono stime e tempo impiegato.",
        pl: "Sumy czasu: widok listy ma sortowalną kolumnę Czas z sumą, strona analiz tablicy sumuje czas według kolumn i osób, a eksporty CSV i JSON zawierają szacunki i przepracowany czas.",
        de: "Zeitsummen: Die Listenansicht hat eine sortierbare Spalte Zeit mit Summe, die Auswertungsseite des Boards summiert die Zeit nach Spalte und Person, und CSV- und JSON-Exporte enthalten Schätzungen und erfasste Zeit.",
        fr: "Totaux de temps : la vue liste a une colonne Temps triable avec un total, la page d'analyse du tableau additionne le temps par colonne et par personne, et les exports CSV et JSON contiennent les estimations et le temps passé.",
        es: "Totales de tiempo: la vista de lista tiene una columna Tiempo ordenable con su total, la página de análisis del tablero suma el tiempo por columna y por persona, y las exportaciones CSV y JSON incluyen estimaciones y tiempo dedicado.",
        pt: "Totais de tempo: a vista de lista tem uma coluna Tempo ordenável com total, a página de análise do quadro soma o tempo por coluna e por pessoa, e as exportações CSV e JSON incluem estimativas e tempo gasto.",
        nl: "Tijdtotalen: de lijstweergave heeft een sorteerbare kolom Tijd met een totaal, de inzichtenpagina van het bord telt de tijd op per kolom en per persoon, en CSV- en JSON-exports bevatten schattingen en bestede tijd.",
        cs: "Součty času: seznam má řaditelný sloupec Čas se součtem, stránka přehledů nástěnky sčítá čas podle sloupců a osob a exporty CSV a JSON obsahují odhady i strávený čas.",
        uk: "Підсумки часу: у списку є сортовна колонка «Час» із підсумком, сторінка аналітики дошки підсумовує час за колонками та людьми, а експорт у CSV і JSON містить оцінки й витрачений час.",
        vi: "Tổng thời gian: chế độ danh sách có cột Thời gian sắp xếp được kèm dòng tổng, trang phân tích của bảng cộng thời gian theo cột và theo người, và tệp xuất CSV, JSON có cả ước tính và thời gian đã dùng.",
      },
      {
        en: "An email address per board: once the instance has an inbound mail domain, owners create an address in board settings, and mail sent to it becomes a card, without an IMAP mailbox. Works with Postmark, Mailgun, Amazon SES or your own mail server.",
        it: "Un indirizzo email per bacheca: quando l'istanza ha un dominio per la posta in arrivo, i proprietari creano un indirizzo nelle impostazioni della bacheca e le email inviate lì diventano schede, senza casella IMAP. Funziona con Postmark, Mailgun, Amazon SES o un tuo server di posta.",
        pl: "Adres e-mail dla każdej tablicy: gdy instancja ma domenę dla poczty przychodzącej, właściciele tworzą adres w ustawieniach tablicy, a wysłane na niego wiadomości stają się kartami, bez skrzynki IMAP. Działa z Postmark, Mailgun, Amazon SES lub własnym serwerem pocztowym.",
        de: "Eine E-Mail-Adresse pro Board: Hat die Instanz eine Domain für eingehende Mail, legen Eigentümer in den Board-Einstellungen eine Adresse an, und Mails an sie werden zu Karten, ganz ohne IMAP-Postfach. Funktioniert mit Postmark, Mailgun, Amazon SES oder dem eigenen Mailserver.",
        fr: "Une adresse e-mail par tableau : dès que l'instance a un domaine de réception, les propriétaires créent une adresse dans les paramètres du tableau, et les e-mails envoyés à celle-ci deviennent des cartes, sans boîte IMAP. Fonctionne avec Postmark, Mailgun, Amazon SES ou ton propre serveur de messagerie.",
        es: "Una dirección de correo por tablero: cuando la instancia tiene un dominio de correo entrante, los propietarios crean una dirección en los ajustes del tablero y el correo enviado a ella se convierte en tarjetas, sin buzón IMAP. Funciona con Postmark, Mailgun, Amazon SES o tu propio servidor de correo.",
        pt: "Um endereço de e-mail por quadro: quando a instância tem um domínio de e-mail de entrada, os donos criam um endereço nas configurações do quadro, e os e-mails enviados a ele viram cartões, sem caixa IMAP. Funciona com Postmark, Mailgun, Amazon SES ou seu próprio servidor de e-mail.",
        nl: "Een e-mailadres per bord: zodra de installatie een domein voor inkomende mail heeft, maken eigenaren in de bordinstellingen een adres aan, en e-mail daaraan wordt een kaart, zonder IMAP-mailbox. Werkt met Postmark, Mailgun, Amazon SES of je eigen mailserver.",
        cs: "E-mailová adresa pro každou nástěnku: když má instance doménu pro příchozí poštu, vlastníci vytvoří adresu v nastavení nástěnky a zprávy na ni poslané se stanou kartami, bez schránky IMAP. Funguje s Postmark, Mailgun, Amazon SES nebo vlastním poštovním serverem.",
        uk: "Адреса ел. пошти для кожної дошки: коли інстанс має домен для вхідної пошти, власники створюють адресу в налаштуваннях дошки, і листи на неї стають картками, без скриньки IMAP. Працює з Postmark, Mailgun, Amazon SES або власним поштовим сервером.",
        vi: "Địa chỉ email cho từng bảng: khi hệ thống có tên miền nhận thư, chủ bảng tạo địa chỉ trong cài đặt bảng, và email gửi đến đó sẽ thành thẻ, không cần hộp thư IMAP. Hoạt động với Postmark, Mailgun, Amazon SES hoặc máy chủ thư của riêng bạn.",
      },
      {
        en: "Gmail and Microsoft 365 without app passwords: when the instance has set up OAuth2, board owners choose Google or Microsoft 365 under Email to card and sign in at the provider. Password mailboxes work as before.",
        it: "Gmail e Microsoft 365 senza password per le app: quando l'istanza ha configurato OAuth2, i proprietari della bacheca scelgono Google o Microsoft 365 in Da email a card e accedono dal provider. Le caselle con password funzionano come prima.",
        pl: "Gmail i Microsoft 365 bez haseł do aplikacji: gdy instancja ma skonfigurowane OAuth2, właściciele tablicy wybierają Google lub Microsoft 365 w sekcji E-mail do karty i logują się u dostawcy. Skrzynki z hasłem działają jak dotąd.",
        de: "Gmail und Microsoft 365 ohne App-Passwörter: Ist auf der Instanz OAuth2 eingerichtet, wählen Board-Eigentümer bei E-Mail zu Karte Google oder Microsoft 365 und melden sich beim Anbieter an. Postfächer mit Passwort funktionieren wie bisher.",
        fr: "Gmail et Microsoft 365 sans mot de passe d'application : quand l'instance a configuré OAuth2, les propriétaires du tableau choisissent Google ou Microsoft 365 dans E-mail vers carte et se connectent chez le fournisseur. Les boîtes avec mot de passe fonctionnent comme avant.",
        es: "Gmail y Microsoft 365 sin contraseñas de aplicación: cuando la instancia tiene configurado OAuth2, los propietarios del tablero eligen Google o Microsoft 365 en Correo a tarjeta e inician sesión en el proveedor. Los buzones con contraseña funcionan como antes.",
        pt: "Gmail e Microsoft 365 sem senhas de app: quando a instância tem OAuth2 configurado, os donos do quadro escolhem Google ou Microsoft 365 em E-mail para cartão e fazem login no provedor. As caixas com senha funcionam como antes.",
        nl: "Gmail en Microsoft 365 zonder app-wachtwoorden: als de installatie OAuth2 heeft ingesteld, kiezen bordeigenaren bij E-mail naar kaart Google of Microsoft 365 en melden ze zich aan bij de aanbieder. Mailboxen met een wachtwoord werken zoals voorheen.",
        cs: "Gmail a Microsoft 365 bez hesel aplikací: když má instance nastavené OAuth2, vlastníci nástěnky v sekci E-mail na kartu zvolí Google nebo Microsoft 365 a přihlásí se u poskytovatele. Schránky s heslem fungují jako dřív.",
        uk: "Gmail і Microsoft 365 без паролів застосунків: якщо на інстансі налаштовано OAuth2, власники дошки обирають Google або Microsoft 365 у розділі «Email у картку» й входять у провайдера. Скриньки з паролем працюють, як і раніше.",
        vi: "Gmail và Microsoft 365 không cần mật khẩu ứng dụng: khi hệ thống đã thiết lập OAuth2, chủ bảng chọn Google hoặc Microsoft 365 trong mục Email thành thẻ và đăng nhập tại nhà cung cấp. Hộp thư dùng mật khẩu hoạt động như trước.",
      },
      {
        en: "Jira import keeps more of the project: issue type, epic, sprint, story points, components and fix versions go into custom fields you pick in the preview, new ones or the board's own. Stories under an epic stay cards instead of becoming checklist items.",
        it: "L'importazione da Jira conserva più del progetto: tipo di ticket, epic, sprint, story point, componenti e versioni di correzione finiscono in campi personalizzati che scegli nell'anteprima, nuovi o già presenti nella bacheca. Le storie sotto un epic restano card invece di diventare voci di checklist.",
        pl: "Import z Jiry zachowuje więcej z projektu: typ zgłoszenia, epik, sprint, story pointy, komponenty i wersje poprawek trafiają do pól niestandardowych wybranych w podglądzie, nowych albo już istniejących na tablicy. Historyjki pod epikiem zostają kartami, a nie pozycjami checklisty.",
        de: "Der Jira-Import übernimmt mehr vom Projekt: Vorgangstyp, Epic, Sprint, Story Points, Komponenten und Lösungsversionen landen in benutzerdefinierten Feldern, die du in der Vorschau wählst, neuen oder denen des Boards. Stories unter einem Epic bleiben Karten statt Checklisteneinträge.",
        fr: "L'import Jira garde davantage du projet : type de ticket, epic, sprint, story points, composants et versions corrigées vont dans des champs personnalisés choisis dans l'aperçu, nouveaux ou déjà présents sur le tableau. Les stories sous un epic restent des cartes au lieu de devenir des éléments de checklist.",
        es: "La importación de Jira conserva más del proyecto: tipo de incidencia, épica, sprint, story points, componentes y versiones de corrección van a campos personalizados que eliges en la vista previa, nuevos o los del tablero. Las historias bajo una épica siguen siendo tarjetas en vez de elementos de checklist.",
        pt: "A importação do Jira guarda mais do projeto: tipo de item, épico, sprint, story points, componentes e versões de correção vão para campos personalizados escolhidos na pré-visualização, novos ou os do quadro. As histórias de um épico continuam cartões em vez de itens de checklist.",
        nl: "De Jira-import neemt meer van het project mee: issuetype, epic, sprint, story points, componenten en fix-versies gaan naar aangepaste velden die je in het voorbeeld kiest, nieuwe of die van het bord. Stories onder een epic blijven kaarten in plaats van checklistitems.",
        cs: "Import z Jiry zachová víc z projektu: typ úkolu, epic, sprint, story pointy, komponenty a opravné verze jdou do vlastních polí, která vyberete v náhledu, nových nebo těch z nástěnky. Stories pod epicem zůstanou kartami místo položek checklistu.",
        uk: "Імпорт із Jira зберігає більше з проєкту: тип задачі, епік, спринт, story points, компоненти й версії виправлень потрапляють у власні поля, які ви обираєте в попередньому перегляді, нові або наявні на дошці. Історії під епіком лишаються картками, а не пунктами чеклиста.",
        vi: "Nhập từ Jira giữ lại nhiều hơn: loại vấn đề, epic, sprint, story point, thành phần và phiên bản sửa được đưa vào các trường tùy chỉnh bạn chọn khi xem trước, trường mới hoặc trường sẵn có của bảng. Các story thuộc một epic vẫn là thẻ thay vì thành mục checklist.",
      },
    ],
  },
  {
    // v1.6.0 (Phase 8: Connect), released 7 December 2026.
    date: "2026-12-07",
    title: {
      en: "Version 1.6", it: "Versione 1.6", pl: "Wersja 1.6", de: "Version 1.6", fr: "Version 1.6",
      es: "Versión 1.6", pt: "Versão 1.6", nl: "Versie 1.6", cs: "Verze 1.6", uk: "Версія 1.6", vi: "Phiên bản 1.6",
    },
    items: [
      {
        en: "Calendar feeds: subscribe from Apple Calendar, Google Calendar or Outlook to your assigned cards with a deadline (Settings) or to every deadline on a board (Calendar feed in the board header). Read only, behind a private address you can replace or turn off at any time.",
        it: "Feed del calendario: iscriviti da Apple Calendar, Google Calendar o Outlook alle card assegnate a te con una scadenza (Impostazioni) o a tutte le scadenze di una bacheca (Feed del calendario nell'intestazione della bacheca). Sola lettura, dietro un indirizzo privato che puoi sostituire o disattivare in ogni momento.",
        pl: "Kanały kalendarza: subskrybuj w Apple Calendar, Google Calendar lub Outlooku przypisane do ciebie karty z terminem (Ustawienia) albo wszystkie terminy na tablicy (Kanał kalendarza w nagłówku tablicy). Tylko do odczytu, pod prywatnym adresem, który w każdej chwili możesz wymienić lub wyłączyć.",
        de: "Kalender-Feeds: Abonniere in Apple Kalender, Google Kalender oder Outlook deine zugewiesenen Karten mit Frist (Einstellungen) oder alle Fristen eines Boards (Kalender-Feed im Board-Kopf). Nur lesbar, hinter einer privaten Adresse, die du jederzeit ersetzen oder ausschalten kannst.",
        fr: "Flux de calendrier : abonne-toi depuis Apple Calendrier, Google Agenda ou Outlook aux cartes qui te sont assignées avec une échéance (Paramètres) ou à toutes les échéances d'un tableau (Flux de calendrier dans l'en-tête du tableau). En lecture seule, derrière une adresse privée que tu peux remplacer ou désactiver à tout moment.",
        es: "Feeds de calendario: suscríbete desde Apple Calendar, Google Calendar u Outlook a tus tarjetas asignadas con fecha límite (Ajustes) o a todas las fechas límite de un tablero (Feed de calendario en la cabecera del tablero). Solo lectura, tras una dirección privada que puedes cambiar o desactivar cuando quieras.",
        pt: "Feeds de calendário: assine no Apple Calendar, Google Agenda ou Outlook os cartões atribuídos a você com prazo (Configurações) ou todos os prazos de um quadro (Feed de calendário no cabeçalho do quadro). Somente leitura, atrás de um endereço privado que você pode trocar ou desativar quando quiser.",
        nl: "Agendafeeds: abonneer je vanuit Apple Agenda, Google Agenda of Outlook op je toegewezen kaarten met een deadline (Instellingen) of op alle deadlines van een bord (Agendafeed in de kop van het bord). Alleen-lezen, achter een privé-adres dat je altijd kunt vervangen of uitzetten.",
        cs: "Kalendářové kanály: přihlas se v Apple Kalendáři, Google Kalendáři nebo Outlooku k odběru karet přiřazených tobě s termínem (Nastavení) nebo všech termínů na nástěnce (Kalendářový kanál v záhlaví nástěnky). Jen pro čtení, za soukromou adresou, kterou můžeš kdykoli vyměnit nebo vypnout.",
        uk: "Календарні стрічки: підпишися в Apple Calendar, Google Calendar чи Outlook на призначені тобі картки з терміном (Налаштування) або на всі терміни дошки (Календарна стрічка в заголовку дошки). Лише для читання, за приватною адресою, яку можна будь-коли замінити або вимкнути.",
        vi: "Nguồn lịch: đăng ký từ Apple Calendar, Google Calendar hoặc Outlook để theo dõi các thẻ được giao cho bạn có hạn chót (Cài đặt) hoặc mọi hạn chót của một bảng (Nguồn lịch ở đầu bảng). Chỉ đọc, qua một địa chỉ riêng mà bạn có thể thay hoặc tắt bất cứ lúc nào.",
      },
      {
        en: "Share links: show a board and its cards to someone without an account, read only, from Share link in the board header (board owners and admins). The link can expire, be replaced or be turned off at any time, and never shows comments or email addresses.",
        it: "Link di condivisione: mostra una bacheca e le sue card a chi non ha un account, in sola lettura, da Link di condivisione nell'intestazione della bacheca (proprietari e amministratori). Il link può scadere, essere sostituito o disattivato in ogni momento e non mostra mai commenti o indirizzi email.",
        pl: "Linki do udostępniania: pokaż tablicę i jej karty komuś bez konta, tylko do odczytu, przez Link do udostępniania w nagłówku tablicy (właściciele i administratorzy). Link może wygasnąć, zostać wymieniony lub wyłączony w każdej chwili i nigdy nie pokazuje komentarzy ani adresów e-mail.",
        de: "Freigabelinks: Zeige ein Board und seine Karten jemandem ohne Konto, nur lesend, über Freigabelink im Board-Kopf (Board-Besitzer und Admins). Der Link kann ablaufen, jederzeit ersetzt oder ausgeschaltet werden und zeigt nie Kommentare oder E-Mail-Adressen.",
        fr: "Liens de partage : montre un tableau et ses cartes à quelqu'un sans compte, en lecture seule, depuis Lien de partage dans l'en-tête du tableau (propriétaires et administrateurs). Le lien peut expirer, être remplacé ou désactivé à tout moment et n'affiche jamais de commentaires ni d'adresses e-mail.",
        es: "Enlaces para compartir: muestra un tablero y sus tarjetas a alguien sin cuenta, solo lectura, desde Enlace para compartir en la cabecera del tablero (propietarios y administradores). El enlace puede caducar, sustituirse o desactivarse cuando quieras y nunca muestra comentarios ni direcciones de correo.",
        pt: "Links de compartilhamento: mostre um quadro e seus cartões a alguém sem conta, somente leitura, em Link de compartilhamento no cabeçalho do quadro (donos e administradores). O link pode expirar, ser trocado ou desativado quando quiser e nunca mostra comentários nem endereços de e-mail.",
        nl: "Deellinks: laat een bord en de kaarten zien aan iemand zonder account, alleen-lezen, via Deellink in de kop van het bord (eigenaren en beheerders). De link kan verlopen, op elk moment vervangen of uitgezet worden en toont nooit reacties of e-mailadressen.",
        cs: "Odkazy ke sdílení: ukaž nástěnku a její karty někomu bez účtu, jen pro čtení, přes Odkaz ke sdílení v záhlaví nástěnky (vlastníci a správci). Odkaz může mít omezenou platnost, kdykoli ho lze nahradit nebo vypnout a nikdy nezobrazuje komentáře ani e-mailové adresy.",
        uk: "Посилання для перегляду: покажи дошку та її картки людині без облікового запису, лише для читання, через Посилання для перегляду в заголовку дошки (власники й адміністратори). Посилання може мати термін дії, його можна будь-коли замінити або вимкнути, і воно ніколи не показує коментарі чи адреси пошти.",
        vi: "Liên kết chia sẻ: cho người không có tài khoản xem một bảng và các thẻ, chỉ đọc, từ Liên kết chia sẻ ở đầu bảng (chủ bảng và quản trị viên). Liên kết có thể hết hạn, được thay hoặc tắt bất cứ lúc nào và không bao giờ hiển thị bình luận hay địa chỉ email.",
      },
      {
        en: "Chat notifications: post new cards, moves, assignments, comments and approaching deadlines to a Slack, Discord or Mattermost channel. Add the channel's incoming webhook in board settings (board owners and admins) and send a test message. The webhook URL is stored encrypted.",
        it: "Notifiche in chat: pubblica nuove card, spostamenti, assegnazioni, commenti e scadenze vicine in un canale Slack, Discord o Mattermost. Aggiungi il webhook in entrata del canale nelle impostazioni della bacheca (proprietari e amministratori) e invia un messaggio di prova. L'URL del webhook è salvato cifrato.",
        pl: "Powiadomienia na czacie: publikuj nowe karty, przeniesienia, przypisania, komentarze i zbliżające się terminy na kanale Slack, Discord lub Mattermost. Dodaj przychodzący webhook kanału w ustawieniach tablicy (właściciele i administratorzy) i wyślij wiadomość testową. Adres URL webhooka jest przechowywany zaszyfrowany.",
        de: "Chat-Benachrichtigungen: Poste neue Karten, Verschiebungen, Zuweisungen, Kommentare und nahende Fristen in einen Slack-, Discord- oder Mattermost-Kanal. Füge den eingehenden Webhook des Kanals in den Board-Einstellungen hinzu (Board-Besitzer und Admins) und sende eine Testnachricht. Die Webhook-URL wird verschlüsselt gespeichert.",
        fr: "Notifications de chat : publie les nouvelles cartes, déplacements, assignations, commentaires et échéances proches dans un canal Slack, Discord ou Mattermost. Ajoute le webhook entrant du canal dans les paramètres du tableau (propriétaires et administrateurs) et envoie un message de test. L'URL du webhook est stockée chiffrée.",
        es: "Notificaciones de chat: publica tarjetas nuevas, movimientos, asignaciones, comentarios y fechas límite próximas en un canal de Slack, Discord o Mattermost. Añade el webhook entrante del canal en los ajustes del tablero (propietarios y administradores) y envía un mensaje de prueba. La URL del webhook se guarda cifrada.",
        pt: "Notificações de chat: publique novos cartões, movimentações, atribuições, comentários e prazos próximos em um canal do Slack, Discord ou Mattermost. Adicione o webhook de entrada do canal nas configurações do quadro (donos e administradores) e envie uma mensagem de teste. A URL do webhook é armazenada criptografada.",
        nl: "Chatmeldingen: plaats nieuwe kaarten, verplaatsingen, toewijzingen, reacties en naderende deadlines in een Slack-, Discord- of Mattermost-kanaal. Voeg de inkomende webhook van het kanaal toe in de bordinstellingen (eigenaren en beheerders) en stuur een testbericht. De webhook-URL wordt versleuteld opgeslagen.",
        cs: "Oznámení do chatu: posílej nové karty, přesuny, přiřazení, komentáře a blížící se termíny do kanálu Slack, Discord nebo Mattermost. Přidej příchozí webhook kanálu v nastavení nástěnky (vlastníci a správci) a pošli testovací zprávu. URL webhooku se ukládá šifrovaně.",
        uk: "Сповіщення в чат: публікуй нові картки, переміщення, призначення, коментарі та наближення термінів у каналі Slack, Discord або Mattermost. Додай вхідний вебхук каналу в налаштуваннях дошки (власники й адміністратори) і надішли тестове повідомлення. URL вебхука зберігається зашифрованим.",
        vi: "Thông báo trò chuyện: đăng thẻ mới, di chuyển, giao việc, bình luận và hạn chót sắp đến lên kênh Slack, Discord hoặc Mattermost. Thêm incoming webhook của kênh trong cài đặt bảng (chủ bảng và quản trị viên) và gửi tin nhắn thử. URL webhook được lưu ở dạng mã hóa.",
      },
      {
        en: "Observer and guest roles: observers open a board and comment, but can not change anything on it. Guests are accounts for clients and freelancers that only see the boards they are invited to. Board owners pick each person's role in board settings; admins mark guests in Admin, Users.",
        it: "Ruoli osservatore e ospite: gli osservatori aprono una bacheca e commentano, ma non possono modificare nulla. Gli ospiti sono account per clienti e freelance che vedono solo le bacheche a cui sono invitati. I proprietari scelgono il ruolo di ognuno nelle impostazioni della bacheca; gli amministratori indicano gli ospiti in Amministrazione, Utenti.",
        pl: "Role obserwatora i gościa: obserwatorzy otwierają tablicę i komentują, ale nie mogą niczego na niej zmieniać. Goście to konta dla klientów i freelancerów, którzy widzą tylko tablice, do których zostali zaproszeni. Właściciele wybierają rolę każdej osoby w ustawieniach tablicy; administratorzy oznaczają gości w Administracja, Użytkownicy.",
        de: "Rollen Beobachter und Gast: Beobachter öffnen ein Board und kommentieren, können darin aber nichts ändern. Gäste sind Konten für Kunden und Freelancer, die nur die Boards sehen, zu denen sie eingeladen sind. Board-Eigentümer wählen die Rolle jeder Person in den Board-Einstellungen; Admins markieren Gäste unter Admin, Benutzer.",
        fr: "Rôles observateur et invité : les observateurs ouvrent un tableau et commentent, mais ne peuvent rien y modifier. Les invités sont des comptes pour clients et freelances qui ne voient que les tableaux auxquels ils sont invités. Les propriétaires choisissent le rôle de chacun dans les paramètres du tableau ; les administrateurs marquent les invités dans Admin, Utilisateurs.",
        es: "Roles de observador e invitado: los observadores abren un tablero y comentan, pero no pueden cambiar nada en él. Los invitados son cuentas para clientes y freelancers que solo ven los tableros a los que se les invita. Los propietarios eligen el rol de cada persona en los ajustes del tablero; los administradores marcan a los invitados en Administración, Usuarios.",
        pt: "Papéis de observador e convidado: observadores abrem um quadro e comentam, mas não podem alterar nada nele. Convidados são contas para clientes e freelancers que só veem os quadros para os quais foram convidados. Donos escolhem o papel de cada pessoa nas configurações do quadro; administradores marcam convidados em Admin, Usuários.",
        nl: "Rollen waarnemer en gast: waarnemers openen een bord en reageren, maar kunnen er niets aan veranderen. Gasten zijn accounts voor klanten en freelancers die alleen de borden zien waarvoor ze zijn uitgenodigd. Eigenaren kiezen ieders rol in de bordinstellingen; beheerders markeren gasten onder Beheer, Gebruikers.",
        cs: "Role pozorovatel a host: pozorovatelé otevřou nástěnku a komentují, ale nemohou na ní nic měnit. Hosté jsou účty pro klienty a freelancery, kteří vidí jen nástěnky, na které jsou pozvaní. Vlastníci volí roli každého v nastavení nástěnky; správci označují hosty v Správa, Uživatelé.",
        uk: "Ролі спостерігача й гостя: спостерігачі відкривають дошку й коментують, але нічого на ній не змінюють. Гості це облікові записи для клієнтів і фрилансерів, які бачать лише дошки, на які їх запросили. Власники обирають роль кожного в налаштуваннях дошки; адміністратори позначають гостей в Адміністрування, Користувачі.",
        vi: "Vai trò người theo dõi và khách: người theo dõi mở bảng và bình luận nhưng không thể thay đổi gì trên bảng. Khách là tài khoản cho khách hàng và người làm tự do, chỉ thấy các bảng họ được mời vào. Chủ bảng chọn vai trò của từng người trong cài đặt bảng; quản trị viên đánh dấu khách trong Quản trị, Người dùng.",
      },
      {
        en: "Custom fields: board owners add typed fields (text, number, date or dropdown) in board settings. Set them on the card panel, see them as columns in the list view, filter by them, and find them in the REST API and in JSON and CSV exports.",
        it: "Campi personalizzati: i proprietari della bacheca aggiungono campi tipizzati (testo, numero, data o menu a tendina) nelle impostazioni della bacheca. Compilali nel pannello della card, vedili come colonne nella vista elenco, filtra per essi e ritrovali nell'API REST e nelle esportazioni JSON e CSV.",
        pl: "Pola niestandardowe: właściciele tablicy dodają w ustawieniach tablicy pola z typem (tekst, liczba, data lub lista rozwijana). Ustawiasz je w panelu karty, widzisz jako kolumny w widoku listy, filtrujesz po nich, a znajdziesz je też w REST API i eksportach JSON i CSV.",
        de: "Benutzerdefinierte Felder: Board-Eigentümer fügen in den Board-Einstellungen typisierte Felder hinzu (Text, Zahl, Datum oder Auswahlliste). Setze sie im Kartenbereich, sieh sie als Spalten in der Listenansicht, filtere danach und finde sie in der REST-API und in JSON- und CSV-Exporten.",
        fr: "Champs personnalisés : les propriétaires d'un tableau ajoutent des champs typés (texte, nombre, date ou liste déroulante) dans les paramètres du tableau. Remplis-les dans le panneau de la carte, vois-les en colonnes dans la vue liste, filtre par eux et retrouve-les dans l'API REST et les exports JSON et CSV.",
        es: "Campos personalizados: los propietarios del tablero añaden campos con tipo (texto, número, fecha o lista desplegable) en los ajustes del tablero. Rellénalos en el panel de la tarjeta, velos como columnas en la vista de lista, filtra por ellos y encuéntralos en la API REST y en las exportaciones JSON y CSV.",
        pt: "Campos personalizados: os donos do quadro adicionam campos com tipo (texto, número, data ou lista suspensa) nas configurações do quadro. Preencha-os no painel do cartão, veja-os como colunas na visualização em lista, filtre por eles e encontre-os na API REST e nas exportações JSON e CSV.",
        nl: "Aangepaste velden: bordeigenaren voegen in de bordinstellingen velden met een type toe (tekst, getal, datum of keuzelijst). Vul ze in op het kaartpaneel, zie ze als kolommen in de lijstweergave, filter erop en vind ze in de REST API en in JSON- en CSV-exports.",
        cs: "Vlastní pole: vlastníci nástěnky přidávají v nastavení nástěnky pole s typem (text, číslo, datum nebo rozbalovací seznam). Vyplníš je v panelu karty, uvidíš je jako sloupce v zobrazení seznamu, můžeš podle nich filtrovat a najdeš je v REST API i v exportech JSON a CSV.",
        uk: "Власні поля: власники дошки додають у налаштуваннях дошки поля з типом (текст, число, дата або випадний список). Заповнюй їх у панелі картки, дивись як колонки у вигляді списку, фільтруй за ними й знаходь їх у REST API та в експорті JSON і CSV.",
        vi: "Trường tùy chỉnh: chủ bảng thêm các trường có kiểu (văn bản, số, ngày hoặc danh sách thả xuống) trong cài đặt bảng. Điền chúng trong bảng thẻ, xem chúng thành cột trong chế độ danh sách, lọc theo chúng và tìm thấy chúng trong REST API cũng như khi xuất JSON và CSV.",
      },
      {
        en: "Email to card: give a board an IMAP mailbox in board settings and every unread message becomes a card in the column you choose, with the subject as title, the text as description and attachments kept. Each message becomes one card, and Kanbun never replies to mail.",
        it: "Da email a card: assegna a una bacheca una casella IMAP nelle impostazioni e ogni messaggio non letto diventa una card nella colonna che scegli, con l'oggetto come titolo, il testo come descrizione e gli allegati conservati. Ogni messaggio diventa una sola card e Kanbun non risponde mai alle email.",
        pl: "E-mail do karty: przypisz tablicy skrzynkę IMAP w ustawieniach tablicy, a każda nieprzeczytana wiadomość stanie się kartą w wybranej kolumnie, z tematem jako tytułem, treścią jako opisem i zachowanymi załącznikami. Każda wiadomość to jedna karta, a Kanbun nigdy nie odpowiada na pocztę.",
        de: "E-Mail zu Karte: Gib einem Board in den Board-Einstellungen ein IMAP-Postfach, und jede ungelesene Nachricht wird eine Karte in der gewählten Spalte, mit dem Betreff als Titel, dem Text als Beschreibung und den Anhängen. Jede Nachricht wird genau eine Karte, und Kanbun antwortet nie auf E-Mails.",
        fr: "E-mail vers carte : donne à un tableau une boîte IMAP dans ses paramètres et chaque message non lu devient une carte dans la colonne choisie, avec l'objet comme titre, le texte comme description et les pièces jointes conservées. Chaque message devient une seule carte, et Kanbun ne répond jamais aux e-mails.",
        es: "Correo a tarjeta: asigna a un tablero un buzón IMAP en sus ajustes y cada mensaje no leído se convierte en una tarjeta en la columna que elijas, con el asunto como título, el texto como descripción y los adjuntos incluidos. Cada mensaje es una sola tarjeta y Kanbun nunca responde correos.",
        pt: "E-mail para cartão: dê a um quadro uma caixa IMAP nas configurações e cada mensagem não lida vira um cartão na coluna que você escolher, com o assunto como título, o texto como descrição e os anexos mantidos. Cada mensagem vira um único cartão, e o Kanbun nunca responde e-mails.",
        nl: "E-mail naar kaart: geef een bord in de bordinstellingen een IMAP-mailbox en elk ongelezen bericht wordt een kaart in de gekozen kolom, met het onderwerp als titel, de tekst als beschrijving en de bijlagen erbij. Elk bericht wordt één kaart, en Kanbun beantwoordt nooit e-mail.",
        cs: "E-mail na kartu: dej nástěnce v jejím nastavení schránku IMAP a každá nepřečtená zpráva se stane kartou ve zvoleném sloupci, s předmětem jako názvem, textem jako popisem a s přílohami. Každá zpráva je jedna karta a Kanbun na poštu nikdy neodpovídá.",
        uk: "Email у картку: додай дошці скриньку IMAP у налаштуваннях, і кожен непрочитаний лист стане карткою в обраній колонці, з темою як назвою, текстом як описом і збереженими вкладеннями. Кожен лист стає однією карткою, і Kanbun ніколи не відповідає на пошту.",
        vi: "Email thành thẻ: gán cho bảng một hộp thư IMAP trong cài đặt bảng, và mỗi thư chưa đọc sẽ thành một thẻ trong cột bạn chọn, với tiêu đề thư làm tên thẻ, nội dung làm mô tả và giữ lại tệp đính kèm. Mỗi thư chỉ thành một thẻ, và Kanbun không bao giờ trả lời thư.",
      },
    ],
  },
  {
    // v1.5.0 (Phase 7: Reach), released 1 December 2026.
    date: "2026-12-01",
    title: {
      en: "Version 1.5", it: "Versione 1.5", pl: "Wersja 1.5", de: "Version 1.5", fr: "Version 1.5",
      es: "Versión 1.5", pt: "Versão 1.5", nl: "Versie 1.5", cs: "Verze 1.5", uk: "Версія 1.5",
    },
    items: [
      {
        en: "More card actions in the command palette (Ctrl+K): set or clear the deadline, add or remove tags, assign anyone on the board, watch, copy the card link and move to the trash with Undo.",
        it: "Più azioni sulle card nella palette dei comandi (Ctrl+K): imposta o rimuovi la scadenza, aggiungi o rimuovi tag, assegna chiunque nella bacheca, segui, copia il link della card e spostala nel Cestino con Annulla.",
        pl: "Więcej działań na kartach w palecie poleceń (Ctrl+K): ustaw lub wyczyść termin, dodaj lub usuń tagi, przypisz dowolną osobę z tablicy, obserwuj, skopiuj link do karty i przenieś ją do Kosza z możliwością cofnięcia.",
        de: "Mehr Kartenaktionen in der Befehlspalette (Strg+K): Frist setzen oder entfernen, Tags hinzufügen oder entfernen, beliebige Personen des Boards zuweisen, beobachten, den Link zur Karte kopieren und sie mit Rückgängig in den Papierkorb legen.",
        fr: "Plus d'actions sur les cartes dans la palette de commandes (Ctrl+K) : définir ou effacer l'échéance, ajouter ou retirer des étiquettes, assigner n'importe qui du tableau, suivre, copier le lien de la carte et la mettre à la corbeille avec Annuler.",
        es: "Más acciones de tarjeta en la paleta de comandos (Ctrl+K): fijar o borrar la fecha límite, añadir o quitar etiquetas, asignar a cualquiera del tablero, seguir, copiar el enlace de la tarjeta y moverla a la papelera con Deshacer.",
        pt: "Mais ações de cartão na paleta de comandos (Ctrl+K): definir ou limpar o prazo, adicionar ou remover etiquetas, atribuir qualquer pessoa do quadro, acompanhar, copiar o link do cartão e movê-lo para a lixeira com Desfazer.",
        nl: "Meer kaartacties in het opdrachtenpalet (Ctrl+K): deadline instellen of wissen, tags toevoegen of verwijderen, iedereen van het bord toewijzen, volgen, de link naar de kaart kopiëren en hem naar de prullenbak verplaatsen met Ongedaan maken.",
        cs: "Víc akcí s kartami v paletě příkazů (Ctrl+K): nastav nebo vymaž termín, přidej nebo odeber štítky, přiřaď kohokoli z nástěnky, sleduj, zkopíruj odkaz na kartu a přesuň ji do koše s možností vrátit.",
        uk: "Більше дій з картками в палітрі команд (Ctrl+K): встанови або очисти термін, додай або прибери мітки, признач будь-кого з дошки, відстежуй, скопіюй посилання на картку й перемісти її в кошик зі скасуванням.",
      },
      {
        en: "Archive cards: from the card menu, the card panel or the command palette, with Undo. Archived cards leave the board and its counts but stay in search, insights and exports, and each board lists them under Archived cards with Restore. Board owners can also archive cards automatically after a number of days in the last column (board settings).",
        it: "Archivia le card: dal menu della card, dal pannello o dalla palette dei comandi, con Annulla. Le card archiviate escono dalla bacheca e dai suoi conteggi ma restano nella ricerca, nelle statistiche e nelle esportazioni, e ogni bacheca le elenca in Card archiviate con Ripristina. I proprietari possono anche archiviarle automaticamente dopo un certo numero di giorni nell'ultima colonna (impostazioni della bacheca).",
        pl: "Archiwizacja kart: z menu karty, panelu albo palety poleceń, z możliwością cofnięcia. Zarchiwizowane karty znikają z tablicy i jej liczników, ale zostają w wyszukiwaniu, statystykach i eksportach, a każda tablica pokazuje je w Zarchiwizowanych kartach z przyciskiem Przywróć. Właściciele tablicy mogą też archiwizować karty automatycznie po kilku dniach w ostatniej kolumnie (ustawienia tablicy).",
        de: "Karten archivieren: über das Kartenmenü, das Karten-Panel oder die Befehlspalette, mit Rückgängig. Archivierte Karten verschwinden vom Board und aus seinen Zahlen, bleiben aber in Suche, Auswertung und Exporten, und jedes Board listet sie unter Archivierte Karten mit Wiederherstellen. Board-Besitzer können Karten auch nach einigen Tagen in der letzten Spalte automatisch archivieren lassen (Board-Einstellungen).",
        fr: "Archiver des cartes : depuis le menu de la carte, son panneau ou la palette de commandes, avec Annuler. Les cartes archivées quittent le tableau et ses compteurs mais restent dans la recherche, les statistiques et les exports, et chaque tableau les liste dans Cartes archivées avec Restaurer. Les propriétaires peuvent aussi archiver automatiquement les cartes après un nombre de jours dans la dernière colonne (paramètres du tableau).",
        es: "Archivar tarjetas: desde el menú de la tarjeta, su panel o la paleta de comandos, con Deshacer. Las tarjetas archivadas salen del tablero y de sus recuentos pero siguen en la búsqueda, las estadísticas y las exportaciones, y cada tablero las muestra en Tarjetas archivadas con Restaurar. Los propietarios también pueden archivarlas automáticamente tras unos días en la última columna (ajustes del tablero).",
        pt: "Arquivar cartões: pelo menu do cartão, pelo painel ou pela paleta de comandos, com Desfazer. Cartões arquivados saem do quadro e das contagens, mas continuam na pesquisa, nas estatísticas e nas exportações, e cada quadro os lista em Cartões arquivados com Restaurar. Donos do quadro também podem arquivar cartões automaticamente depois de alguns dias na última coluna (configurações do quadro).",
        nl: "Kaarten archiveren: via het kaartmenu, het kaartpaneel of het opdrachtenpalet, met Ongedaan maken. Gearchiveerde kaarten verdwijnen van het bord en uit de tellingen, maar blijven in zoeken, inzichten en exports, en elk bord toont ze onder Gearchiveerde kaarten met Terugzetten. Bordeigenaren kunnen kaarten ook automatisch laten archiveren na een aantal dagen in de laatste kolom (bordinstellingen).",
        cs: "Archivace karet: z menu karty, jejího panelu nebo palety příkazů, s možností vrátit. Archivované karty zmizí z nástěnky i z jejích počtů, ale zůstanou ve vyhledávání, přehledech a exportech a každá nástěnka je ukazuje v Archivovaných kartách s tlačítkem Obnovit. Vlastníci nástěnky můžou karty archivovat i automaticky po několika dnech v posledním sloupci (nastavení nástěnky).",
        uk: "Архівування карток: з меню картки, її панелі чи палітри команд, зі скасуванням. Архівовані картки зникають з дошки та її лічильників, але лишаються в пошуку, аналітиці й експорті, а кожна дошка показує їх у розділі Архівовані картки з кнопкою Відновити. Власники дошки також можуть автоматично архівувати картки після кількох днів в останній колонці (налаштування дошки).",
        vi: "Lưu trữ thẻ: từ menu của thẻ, bảng chi tiết thẻ hoặc khung tìm kiếm và lệnh, có Hoàn tác. Thẻ đã lưu trữ rời khỏi bảng và số liệu của bảng nhưng vẫn có trong tìm kiếm, phân tích và bản xuất, và mỗi bảng liệt kê chúng trong Thẻ đã lưu trữ với nút Khôi phục. Chủ bảng cũng có thể tự động lưu trữ thẻ sau một số ngày nằm trong cột cuối cùng (cài đặt bảng).",
      },
      {
        en: "Scheduled backups for SQLite: set BACKUP_SCHEDULE (daily or weekly) and BACKUP_DIR, or use the attachments S3 bucket, and Kanbun writes the same archive as Download backup and keeps the newest ones (BACKUP_KEEP, default 7). Admin > Backup and export shows the last run and has Run backup now. On PostgreSQL the page shows a pg_dump schedule instead.",
        it: "Backup pianificati per SQLite: imposta BACKUP_SCHEDULE (daily o weekly) e BACKUP_DIR, oppure usa il bucket S3 degli allegati, e Kanbun scrive lo stesso archivio di Scarica backup conservando i più recenti (BACKUP_KEEP, predefinito 7). Admin > Backup ed esportazione mostra l'ultima esecuzione e ha Esegui backup ora. Con PostgreSQL la pagina mostra invece una pianificazione di pg_dump.",
        pl: "Zaplanowane kopie zapasowe dla SQLite: ustaw BACKUP_SCHEDULE (daily lub weekly) i BACKUP_DIR albo użyj zasobnika S3 z załącznikami, a Kanbun będzie zapisywać to samo archiwum co Pobierz kopię zapasową i zachowa najnowsze (BACKUP_KEEP, domyślnie 7). Admin > Kopia zapasowa i eksport pokazuje ostatnie uruchomienie i ma przycisk Wykonaj kopię teraz. Przy PostgreSQL strona pokazuje zamiast tego harmonogram pg_dump.",
        de: "Geplante Backups für SQLite: Setze BACKUP_SCHEDULE (daily oder weekly) und BACKUP_DIR oder nutze den S3-Bucket der Anhänge, und Kanbun schreibt dasselbe Archiv wie Backup herunterladen und behält die neuesten (BACKUP_KEEP, Standard 7). Admin > Backup und Export zeigt den letzten Lauf und hat Backup jetzt ausführen. Bei PostgreSQL zeigt die Seite stattdessen einen pg_dump-Zeitplan.",
        fr: "Sauvegardes planifiées pour SQLite : définis BACKUP_SCHEDULE (daily ou weekly) et BACKUP_DIR, ou utilise le bucket S3 des pièces jointes, et Kanbun écrit la même archive que Télécharger la sauvegarde en gardant les plus récentes (BACKUP_KEEP, 7 par défaut). Admin > Sauvegarde et export montre la dernière exécution et propose Sauvegarder maintenant. Avec PostgreSQL, la page montre plutôt une planification de pg_dump.",
        es: "Copias de seguridad programadas para SQLite: define BACKUP_SCHEDULE (daily o weekly) y BACKUP_DIR, o usa el bucket S3 de los adjuntos, y Kanbun escribe el mismo archivo que Descargar copia de seguridad y conserva los más recientes (BACKUP_KEEP, 7 por defecto). Admin > Copia de seguridad y exportación muestra la última ejecución y tiene Hacer copia ahora. Con PostgreSQL la página muestra en su lugar una programación de pg_dump.",
        pt: "Backups agendados para SQLite: defina BACKUP_SCHEDULE (daily ou weekly) e BACKUP_DIR, ou use o bucket S3 dos anexos, e o Kanbun grava o mesmo arquivo de Baixar backup e mantém os mais recentes (BACKUP_KEEP, padrão 7). Admin > Backup e exportação mostra a última execução e tem Fazer backup agora. No PostgreSQL a página mostra um agendamento de pg_dump.",
        nl: "Geplande back-ups voor SQLite: zet BACKUP_SCHEDULE (daily of weekly) en BACKUP_DIR, of gebruik de S3-bucket van de bijlagen, en Kanbun schrijft hetzelfde archief als Back-up downloaden en bewaart de nieuwste (BACKUP_KEEP, standaard 7). Beheer > Back-up en export toont de laatste run en heeft Nu back-up maken. Bij PostgreSQL toont de pagina in plaats daarvan een pg_dump-schema.",
        cs: "Naplánované zálohy pro SQLite: nastav BACKUP_SCHEDULE (daily nebo weekly) a BACKUP_DIR, nebo použij bucket S3 s přílohami, a Kanbun bude zapisovat stejný archiv jako Stáhnout zálohu a ponechá ty nejnovější (BACKUP_KEEP, výchozí 7). Správa > Zálohy a export ukazuje poslední běh a má Zálohovat teď. S PostgreSQL stránka místo toho ukáže plán pro pg_dump.",
        uk: "Заплановані резервні копії для SQLite: встанови BACKUP_SCHEDULE (daily або weekly) і BACKUP_DIR або використай бакет S3 з вкладеннями, і Kanbun записуватиме той самий архів, що й Завантажити резервну копію, зберігаючи найновіші (BACKUP_KEEP, типово 7). Адміністрування > Резервні копії та експорт показує останній запуск і має кнопку Створити копію зараз. З PostgreSQL сторінка натомість показує розклад для pg_dump.",
        vi: "Sao lưu theo lịch cho SQLite: đặt BACKUP_SCHEDULE (daily hoặc weekly) và BACKUP_DIR, hoặc dùng bucket S3 của tệp đính kèm, và Kanbun sẽ ghi cùng tệp nén như Tải xuống bản sao lưu và giữ lại các bản mới nhất (BACKUP_KEEP, mặc định 7). Quản trị > Sao lưu và xuất hiển thị lần chạy gần nhất và có nút Sao lưu ngay. Với PostgreSQL, trang này hiển thị lịch chạy pg_dump thay thế.",
      },
      {
        en: "Calmer cards: no more colored edges. High and Critical priority show as a pill beside the tags, and the cover color as a small swatch.",
        it: "Card più tranquille: niente più bordi colorati. Le priorità Alta e Critica appaiono come etichetta accanto ai tag, e il colore di copertina come un piccolo campione.",
        pl: "Spokojniejsze karty: koniec z kolorowymi krawędziami. Priorytet Wysoki i Krytyczny widać jako plakietkę obok tagów, a kolor okładki jako małą próbkę.",
        de: "Ruhigere Karten: keine farbigen Ränder mehr. Hohe und kritische Priorität erscheinen als Badge neben den Tags, die Titelfarbe als kleines Farbfeld.",
        fr: "Des cartes plus calmes : plus de bords colorés. Les priorités Haute et Critique s'affichent en pastille à côté des étiquettes, et la couleur de couverture en petit échantillon.",
        es: "Tarjetas más tranquilas: se acabaron los bordes de color. La prioridad Alta y Crítica aparece como una etiqueta junto a las demás, y el color de portada como una pequeña muestra.",
        pt: "Cartões mais calmos: sem bordas coloridas. As prioridades Alta e Crítica aparecem como um selo ao lado das etiquetas, e a cor de capa como uma pequena amostra.",
        nl: "Rustigere kaarten: geen gekleurde randen meer. Hoge en kritieke prioriteit staan als label naast de tags, en de omslagkleur als een klein kleurstaaltje.",
        cs: "Klidnější karty: žádné barevné okraje. Vysoká a kritická priorita se zobrazí jako štítek vedle ostatních štítků a barva obálky jako malý vzorek.",
        uk: "Спокійніші картки: більше жодних кольорових країв. Високий і критичний пріоритет видно як позначку поруч із мітками, а колір обкладинки як маленький зразок.",
        vi: "Thẻ gọn gàng hơn: không còn viền màu. Độ ưu tiên Cao và Khẩn cấp hiện thành một nhãn cạnh các nhãn khác, còn màu ảnh bìa là một ô màu nhỏ.",
      },
    ],
  },
  {
    date: "2026-11-19",
    title: {
      en: "Version 1.4", it: "Versione 1.4", pl: "Wersja 1.4", de: "Version 1.4", fr: "Version 1.4",
      es: "Versión 1.4", pt: "Versão 1.4", nl: "Versie 1.4", cs: "Verze 1.4", uk: "Версія 1.4",
    },
    items: [
      {
        en: "Board insights: cycle time, throughput, cumulative flow and cards that are stuck. Open them from the board header.",
        it: "Statistiche della bacheca: tempo di ciclo, throughput, flusso cumulativo e card ferme. Aprile dall'intestazione della bacheca.",
        pl: "Statystyki tablicy: czas cyklu, przepustowość, przepływ skumulowany i karty, które utknęły. Otworzysz je z nagłówka tablicy.",
        de: "Auswertung des Boards: Durchlaufzeit, Durchsatz, kumulativer Fluss und hängende Karten. Öffne sie oben im Board.",
        fr: "Statistiques du tableau : temps de cycle, débit, flux cumulé et cartes bloquées. Ouvre-les depuis l'en-tête du tableau.",
        es: "Estadísticas del tablero: tiempo de ciclo, rendimiento, flujo acumulado y tarjetas estancadas. Ábrelas desde la cabecera del tablero.",
        pt: "Estatísticas do quadro: tempo de ciclo, vazão, fluxo cumulativo e cartões parados. Abra pelo cabeçalho do quadro.",
        nl: "Bordinzichten: doorlooptijd, doorvoer, cumulatieve flow en kaarten die vastzitten. Open ze vanuit de kop van het bord.",
        cs: "Přehledy nástěnky: doba cyklu, propustnost, kumulativní tok a karty, které uvízly. Otevřeš je z hlavičky nástěnky.",
        uk: "Аналітика дошки: час циклу, пропускна здатність, кумулятивний потік і картки, що застрягли. Відкрий її із заголовка дошки.",
      },
      {
        en: "Swimlanes: group the board by assignee, priority or tag, and drag cards between lanes.",
        it: "Corsie: raggruppa la bacheca per assegnatario, priorità o tag e trascina le card tra le corsie.",
        pl: "Tory: grupuj tablicę według osoby, priorytetu lub tagu i przeciągaj karty między torami.",
        de: "Bahnen: gruppiere das Board nach zugewiesener Person, Priorität oder Tag und ziehe Karten zwischen den Bahnen.",
        fr: "Couloirs : regroupe le tableau par responsable, priorité ou étiquette, et glisse les cartes d'un couloir à l'autre.",
        es: "Carriles: agrupa el tablero por responsable, prioridad o etiqueta, y arrastra tarjetas entre carriles.",
        pt: "Raias: agrupe o quadro por responsável, prioridade ou etiqueta e arraste cartões entre as raias.",
        nl: "Banen: groepeer het bord op uitvoerder, prioriteit of tag, en sleep kaarten tussen de banen.",
        cs: "Dráhy: seskup nástěnku podle řešitele, priority nebo štítku a přetahuj karty mezi drahami.",
        uk: "Доріжки: групуй дошку за виконавцем, пріоритетом або міткою й перетягуй картки між доріжками.",
      },
      {
        en: "Automations: rules in board settings set fields when a card enters a column, or move it when its deadline passes. Every change can be undone.",
        it: "Automazioni: le regole nelle impostazioni della bacheca impostano i campi quando una card entra in una colonna, o la spostano quando scade. Ogni modifica si può annullare.",
        pl: "Automatyzacje: reguły w ustawieniach tablicy ustawiają pola, gdy karta trafia do kolumny, albo przenoszą ją po terminie. Każdą zmianę możesz cofnąć.",
        de: "Automationen: Regeln in den Board-Einstellungen setzen Felder, wenn eine Karte in eine Spalte kommt, oder verschieben sie nach Ablauf der Frist. Jede Änderung lässt sich rückgängig machen.",
        fr: "Automatisations : des règles dans les paramètres du tableau remplissent des champs quand une carte entre dans une colonne, ou la déplacent à l'échéance. Chaque changement peut être annulé.",
        es: "Automatizaciones: las reglas en los ajustes del tablero cambian campos cuando una tarjeta entra en una columna, o la mueven al vencer su fecha límite. Puedes deshacer cada cambio.",
        pt: "Automações: regras nas configurações do quadro preenchem campos quando um cartão entra em uma coluna, ou o movem quando o prazo vence. Toda mudança pode ser desfeita.",
        nl: "Automatiseringen: regels in de bordinstellingen vullen velden in als een kaart een kolom binnenkomt, of verplaatsen hem als de deadline verstrijkt. Elke wijziging kun je ongedaan maken.",
        cs: "Automatizace: pravidla v nastavení nástěnky vyplní pole, když karta vstoupí do sloupce, nebo ji po termínu přesunou. Každou změnu můžeš vrátit.",
        uk: "Автоматизації: правила в налаштуваннях дошки заповнюють поля, коли картка потрапляє в колонку, або переміщують її після терміну. Кожну зміну можна скасувати.",
      },
    ],
  },
  {
    date: "2026-11-19",
    title: {
      en: "Version 1.3", it: "Versione 1.3", pl: "Wersja 1.3", de: "Version 1.3", fr: "Version 1.3",
      es: "Versión 1.3", pt: "Versão 1.3", nl: "Versie 1.3", cs: "Verze 1.3", uk: "Версія 1.3",
    },
    items: [
      {
        en: "Kanbun now speaks French, Spanish, Portuguese, Dutch, Czech and Ukrainian. Pick your language in Settings.",
        it: "Kanbun ora parla francese, spagnolo, portoghese, olandese, ceco e ucraino. Scegli la lingua nelle Impostazioni.",
        pl: "Kanbun mówi teraz po francusku, hiszpańsku, portugalsku, niderlandzku, czesku i ukraińsku. Język wybierzesz w Ustawieniach.",
        de: "Kanbun spricht jetzt Französisch, Spanisch, Portugiesisch, Niederländisch, Tschechisch und Ukrainisch. Wähle deine Sprache in den Einstellungen.",
        fr: "Kanbun parle désormais français, espagnol, portugais, néerlandais, tchèque et ukrainien. Choisis ta langue dans les Paramètres.",
        es: "Kanbun ahora habla francés, español, portugués, neerlandés, checo y ucraniano. Elige tu idioma en Ajustes.",
        pt: "O Kanbun agora fala francês, espanhol, português, holandês, tcheco e ucraniano. Escolha seu idioma nas Configurações.",
        nl: "Kanbun spreekt nu Frans, Spaans, Portugees, Nederlands, Tsjechisch en Oekraïens. Kies je taal in de Instellingen.",
        cs: "Kanbun teď mluví francouzsky, španělsky, portugalsky, nizozemsky, česky a ukrajinsky. Jazyk si vyber v Nastavení.",
        uk: "Kanbun тепер розмовляє французькою, іспанською, португальською, нідерландською, чеською та українською. Обери мову в Налаштуваннях.",
      },
      {
        en: "Image attachments load as small previews, and the full image opens on click.",
        it: "Le immagini allegate si caricano come piccole anteprime e l'immagine intera si apre con un clic.",
        pl: "Załączone obrazki ładują się jako małe podglądy, a pełny obraz otwiera się po kliknięciu.",
        de: "Bildanhänge laden als kleine Vorschau, das ganze Bild öffnet sich per Klick.",
        fr: "Les images jointes s'affichent en petits aperçus, et l'image complète s'ouvre d'un clic.",
        es: "Las imágenes adjuntas se cargan como vistas previas pequeñas y la imagen completa se abre con un clic.",
        pt: "Imagens anexadas carregam como prévias pequenas, e a imagem completa abre com um clique.",
        nl: "Afbeeldingsbijlagen laden als kleine voorbeelden, en de volledige afbeelding opent met een klik.",
        cs: "Obrázkové přílohy se načítají jako malé náhledy a celý obrázek se otevře kliknutím.",
        uk: "Вкладені зображення завантажуються як невеликі прев'ю, а повне зображення відкривається кліком.",
      },
    ],
  },
  {
    date: "2026-11-19",
    title: { en: "Version 1.2", it: "Versione 1.2", pl: "Wersja 1.2", de: "Version 1.2" },
    items: [
      {
        en: "Clearing a filter on a big board is about twice as fast again.",
        it: "Azzerare un filtro su una bacheca grande è di nuovo circa due volte più veloce.",
        pl: "Czyszczenie filtra na dużej tablicy jest znów około dwa razy szybsze.",
        de: "Einen Filter auf einem großen Board zurückzusetzen ist noch einmal etwa doppelt so schnell.",
      },
      {
        en: "A comment sent again after a dropped connection is posted only once, and checklist ticks and comments made offline show on the board card right away.",
        it: "Un commento inviato di nuovo dopo una connessione interrotta viene pubblicato una sola volta, e spunte e commenti fatti offline compaiono subito sulla card della bacheca.",
        pl: "Komentarz wysłany ponownie po zerwanym połączeniu pojawia się tylko raz, a odhaczenia i komentarze zrobione offline od razu widać na karcie na tablicy.",
        de: "Ein nach einem Verbindungsabbruch erneut gesendeter Kommentar erscheint nur einmal, und offline gesetzte Häkchen und Kommentare siehst du sofort auf der Karte im Board.",
      },
    ],
  },
  {
    date: "2026-11-18",
    title: { en: "Version 1.1", it: "Versione 1.1", pl: "Wersja 1.1", de: "Version 1.1" },
    items: [
      {
        en: "Open cards offline too: details stay readable, and checklist ticks and comments sync when you are back online.",
        it: "Apri le card anche offline: i dettagli restano leggibili e spunte della checklist e commenti si sincronizzano quando torni online.",
        pl: "Otwieraj karty także offline: szczegóły są dostępne, a odhaczenia na liście i komentarze synchronizują się po powrocie sieci.",
        de: "Öffne Karten auch offline: Details bleiben lesbar, und Checklisten-Häkchen und Kommentare werden synchronisiert, sobald du wieder online bist.",
      },
      {
        en: "Dragging cards and clearing filters on big boards is about twice as fast.",
        it: "Trascinare le card e azzerare i filtri sulle bacheche grandi è circa due volte più veloce.",
        pl: "Przeciąganie kart i czyszczenie filtrów na dużych tablicach jest około dwa razy szybsze.",
        de: "Karten ziehen und Filter zurücksetzen ist auf großen Boards etwa doppelt so schnell.",
      },
    ],
  },
  {
    date: "2026-11-18",
    title: { en: "Version 1.0", it: "Versione 1.0", pl: "Wersja 1.0", de: "Version 1.0" },
    items: [
      {
        en: "Sign in with your company account (single sign-on), and protect password accounts with two-factor authentication.",
        it: "Accedi con l'account aziendale (single sign-on) e proteggi gli account con password con l'autenticazione a due fattori.",
        pl: "Logowanie kontem firmowym (single sign-on) i ochrona kont z hasłem weryfikacją dwuetapową.",
        de: "Melde dich mit deinem Firmenkonto an (Single Sign-on) und schütze Passwortkonten mit Zwei-Faktor-Authentifizierung.",
      },
      {
        en: "Import boards from Trello or CSV, export them as JSON or CSV, and download a full backup as an admin.",
        it: "Importa bacheche da Trello o CSV, esportale in JSON o CSV e, come admin, scarica un backup completo.",
        pl: "Importuj tablice z Trello lub CSV, eksportuj je do JSON lub CSV, a jako admin pobierz pełną kopię zapasową.",
        de: "Importiere Boards aus Trello oder CSV, exportiere sie als JSON oder CSV und lade als Admin ein vollständiges Backup herunter.",
      },
      {
        en: "Connect other tools with the REST API, personal access tokens and webhooks.",
        it: "Collega altri strumenti con la REST API, i token di accesso personali e i webhook.",
        pl: "Łącz inne narzędzia przez REST API, osobiste tokeny dostępu i webhooki.",
        de: "Verbinde andere Tools über die REST-API, persönliche Zugriffstoken und Webhooks.",
      },
      {
        en: "Boards you opened stay readable offline, and changes you make offline sync when you are back online.",
        it: "Le bacheche aperte restano leggibili offline e le modifiche fatte offline si sincronizzano quando torni online.",
        pl: "Otwierane tablice są dostępne offline, a zmiany zrobione bez sieci synchronizują się po powrocie połączenia.",
        de: "Geöffnete Boards bleiben offline lesbar, und offline gemachte Änderungen werden synchronisiert, sobald du wieder online bist.",
      },
      {
        en: "Big boards are much faster, and the command palette can now move, assign and prioritize cards.",
        it: "Le bacheche grandi sono molto più veloci e la palette dei comandi ora sposta, assegna e cambia priorità alle card.",
        pl: "Duże tablice działają dużo szybciej, a paleta poleceń potrafi teraz przenosić, przypisywać i ustawiać priorytet kart.",
        de: "Große Boards sind viel schneller, und die Befehlspalette kann jetzt Karten verschieben, zuweisen und priorisieren.",
      },
    ],
  },
  {
    date: "2026-11-18",
    title: { en: "Version 0.6.0", it: "Versione 0.6.0", pl: "Wersja 0.6.0", de: "Version 0.6.0" },
    items: [
      {
        en: "See who else is on the board and who has the same card open, and watch teammates' changes slide into place.",
        it: "Vedi chi altro è sulla bacheca e chi ha aperto la stessa card, e guarda le modifiche dei colleghi andare al loro posto.",
        pl: "Zobacz, kto jeszcze jest na tablicy i kto ma otwartą tę samą kartę, a zmiany współpracowników płynnie wskakują na miejsce.",
        de: "Sieh, wer noch auf dem Board ist und wer dieselbe Karte geöffnet hat, und wie Änderungen im Team an ihren Platz gleiten.",
      },
      {
        en: "Watch cards and boards, and choose in Settings which notifications you get in the app, by email or not at all.",
        it: "Segui card e bacheche e scegli nelle Impostazioni quali notifiche ricevere nell'app, via email o per niente.",
        pl: "Obserwuj karty i tablice, a w Ustawieniach wybierz, które powiadomienia dostajesz w aplikacji, e-mailem albo wcale.",
        de: "Beobachte Karten und Boards und wähle in den Einstellungen, welche Benachrichtigungen du in der App, per E-Mail oder gar nicht bekommst.",
      },
      {
        en: "Attach files and images to cards, and give checklist items their own assignee and due date.",
        it: "Allega file e immagini alle card e assegna a ogni voce della checklist una persona e una scadenza.",
        pl: "Dołączaj pliki i obrazy do kart, a punktom listy kontrolnej przypisuj osobę i termin.",
        de: "Hänge Dateien und Bilder an Karten an und gib Checklistenpunkten eine eigene zuständige Person und ein Fälligkeitsdatum.",
      },
      {
        en: "Card templates and cards that repeat every day, week or month.",
        it: "Modelli di card e card che si ripetono ogni giorno, settimana o mese.",
        pl: "Szablony kart i karty powtarzane codziennie, co tydzień albo co miesiąc.",
        de: "Kartenvorlagen und Karten, die sich täglich, wöchentlich oder monatlich wiederholen.",
      },
      {
        en: "A new install now starts with a setup screen in the browser and a first board from a template.",
        it: "Una nuova installazione ora parte con una schermata di configurazione nel browser e una prima bacheca da un modello.",
        pl: "Nowa instalacja zaczyna się teraz od ekranu konfiguracji w przeglądarce i pierwszej tablicy z szablonu.",
        de: "Eine neue Installation beginnt jetzt mit einem Einrichtungsbildschirm im Browser und einem ersten Board aus einer Vorlage.",
      },
    ],
  },
  {
    date: "2026-11-18",
    title: { en: "Version 0.5.0", it: "Versione 0.5.0", pl: "Wersja 0.5.0", de: "Version 0.5.0" },
    items: [
      {
        en: "Press Ctrl+K (Cmd+K on a Mac) to search every board, card and comment.",
        it: "Premi Ctrl+K (Cmd+K su Mac) per cercare in tutte le bacheche, card e commenti.",
        pl: "Naciśnij Ctrl+K (Cmd+K na Macu), aby przeszukać wszystkie tablice, karty i komentarze.",
        de: "Drücke Strg+K (Cmd+K auf dem Mac), um alle Boards, Karten und Kommentare zu durchsuchen.",
      },
      {
        en: "List and calendar views for every board, and saved filters for the whole team.",
        it: "Viste elenco e calendario per ogni bacheca e filtri salvati per tutto il team.",
        pl: "Widok listy i kalendarza dla każdej tablicy oraz zapisane filtry dla całego zespołu.",
        de: "Listen- und Kalenderansicht für jedes Board und gespeicherte Filter fürs ganze Team.",
      },
      {
        en: "Each card now shows its history: who moved, renamed or assigned it, and when.",
        it: "Ogni card mostra la sua cronologia: chi l'ha spostata, rinominata o assegnata, e quando.",
        pl: "Każda karta pokazuje historię: kto ją przeniósł, zmienił nazwę lub przypisał, i kiedy.",
        de: "Jede Karte zeigt ihren Verlauf: wer sie verschoben, umbenannt oder zugewiesen hat, und wann.",
      },
      {
        en: "Pin your favourite boards, see what is overdue at a glance, and find your work grouped by due date.",
        it: "Fissa le bacheche preferite, vedi subito cosa è scaduto e trova il tuo lavoro raggruppato per scadenza.",
        pl: "Przypinaj ulubione tablice, od razu widź zaległości, a swoje zadania znajdziesz pogrupowane według terminu.",
        de: "Hefte Lieblingsboards an, sieh Überfälliges auf einen Blick und finde deine Aufgaben nach Fälligkeit gruppiert.",
      },
    ],
  },
  {
    date: "2026-11-17",
    title: { en: "Version 0.4.0", it: "Versione 0.4.0", pl: "Wersja 0.4.0", de: "Version 0.4.0" },
    items: [
      {
        en: "Drag cards and columns with a mouse, on your phone (press and hold) or with the keyboard.",
        it: "Trascina card e colonne con il mouse, sul telefono (tieni premuto) o con la tastiera.",
        pl: "Przeciągaj karty i kolumny myszą, na telefonie (przytrzymaj) albo klawiaturą.",
        de: "Ziehe Karten und Spalten mit der Maus, auf dem Handy (gedrückt halten) oder mit der Tastatur.",
      },
      {
        en: "Cards open in a side panel, so the board stays where you left it.",
        it: "Le card si aprono in un pannello laterale, così la bacheca resta dove l'hai lasciata.",
        pl: "Karty otwierają się w panelu bocznym, więc tablica zostaje tam, gdzie była.",
        de: "Karten öffnen sich in einem Seitenbereich, das Board bleibt, wo du es verlassen hast.",
      },
      {
        en: "A cleaner card: relative deadlines, a Blocked label and priority only when it matters.",
        it: "Una card più pulita: scadenze relative, etichetta Bloccata e priorità solo quando conta.",
        pl: "Czytelniejsza karta: terminy względne, etykieta Zablokowana i priorytet tylko wtedy, gdy ma znaczenie.",
        de: "Eine klarere Karte: relative Fristen, ein Blockiert-Label und Priorität nur, wenn sie zählt.",
      },
      {
        en: "Menus on cards and columns, \"Move to\", collapsible columns and keyboard shortcuts (press ?).",
        it: "Menu su card e colonne, \"Sposta in\", colonne comprimibili e scorciatoie da tastiera (premi ?).",
        pl: "Menu kart i kolumn, „Przenieś do”, zwijane kolumny i skróty klawiszowe (naciśnij ?).",
        de: "Menüs für Karten und Spalten, „Verschieben nach“, einklappbare Spalten und Tastenkürzel (drücke ?).",
      },
    ],
  },
  {
    date: "2026-11-17",
    title: { en: "Version 0.3.0", it: "Versione 0.3.0", pl: "Wersja 0.3.0", de: "Version 0.3.0" },
    items: [
      {
        en: "Deleted something by mistake? Press Undo, or restore it from the new Trash for 30 days.",
        it: "Eliminato qualcosa per errore? Premi Annulla, oppure ripristinalo dal nuovo Cestino entro 30 giorni.",
        pl: "Usunięte przez pomyłkę? Kliknij Cofnij albo przywróć z nowego Kosza w ciągu 30 dni.",
        de: "Versehentlich gelöscht? Klicke auf Rückgängig oder stelle es 30 Tage lang aus dem neuen Papierkorb wieder her.",
      },
      {
        en: "Admins can deactivate accounts. The person's cards and comments stay.",
        it: "Gli amministratori possono disattivare gli account. Card e commenti della persona restano.",
        pl: "Administratorzy mogą dezaktywować konta. Karty i komentarze tej osoby zostają.",
        de: "Admins können Konten deaktivieren. Karten und Kommentare der Person bleiben erhalten.",
      },
      {
        en: "A fresh look: new typeface, calmer colors and better contrast in light and dark themes.",
        it: "Un aspetto nuovo: nuovo carattere, colori più calmi e contrasto migliore nei temi chiaro e scuro.",
        pl: "Nowy wygląd: nowa czcionka, spokojniejsze kolory i lepszy kontrast w jasnym i ciemnym motywie.",
        de: "Ein frischer Look: neue Schrift, ruhigere Farben und besserer Kontrast im hellen und dunklen Design.",
      },
      {
        en: "When something fails, you now see a short message saying what went wrong.",
        it: "Quando qualcosa non va, ora vedi un breve messaggio che spiega cosa è successo.",
        pl: "Gdy coś się nie uda, zobaczysz krótki komunikat, co poszło nie tak.",
        de: "Wenn etwas fehlschlägt, siehst du jetzt eine kurze Meldung, was schiefgelaufen ist.",
      },
    ],
  },
  {
    date: "2026-11-17",
    title: { en: "Version 0.2.3", it: "Versione 0.2.3", pl: "Wersja 0.2.3", de: "Version 0.2.3" },
    items: [
      {
        en: "The board uses the full window width, so every column is visible.",
        it: "La bacheca usa tutta la larghezza della finestra, così ogni colonna è visibile.",
        pl: "Tablica zajmuje całą szerokość okna, więc widać wszystkie kolumny.",
        de: "Das Board nutzt die volle Fensterbreite, sodass alle Spalten sichtbar sind.",
      },
      {
        en: "Deleting anything now asks for confirmation first.",
        it: "Ora ogni eliminazione chiede prima una conferma.",
        pl: "Każde usuwanie wymaga teraz potwierdzenia.",
        de: "Jedes Löschen fragt jetzt zuerst nach einer Bestätigung.",
      },
      {
        en: "The System theme now follows your operating system.",
        it: "Il tema Sistema ora segue il sistema operativo.",
        pl: "Motyw systemowy podąża teraz za ustawieniem systemu.",
        de: "Das System-Design folgt jetzt deinem Betriebssystem.",
      },
      {
        en: "Upgraded to Next.js 16 and React 19.",
        it: "Aggiornato a Next.js 16 e React 19.",
        pl: "Aktualizacja do Next.js 16 i React 19.",
        de: "Aktualisiert auf Next.js 16 und React 19.",
      },
    ],
  },
  {
    date: "2026-11-17",
    title: { en: "Version 0.2.2", it: "Versione 0.2.2", pl: "Wersja 0.2.2", de: "Version 0.2.2" },
    items: [
      {
        en: "@mentions followed by punctuation now notify the right person.",
        it: "Le @menzioni seguite da punteggiatura ora avvisano la persona giusta.",
        pl: "@wzmianki z interpunkcją na końcu powiadamiają teraz właściwą osobę.",
        de: "@Erwähnungen mit nachfolgendem Satzzeichen benachrichtigen jetzt die richtige Person.",
      },
      {
        en: "Markdown fixes for code and links.",
        it: "Correzioni Markdown per codice e link.",
        pl: "Poprawki Markdown dla kodu i linków.",
        de: "Markdown-Korrekturen für Code und Links.",
      },
      {
        en: "Complete German, Italian and Polish translations.",
        it: "Traduzioni complete in tedesco, italiano e polacco.",
        pl: "Pełne tłumaczenia niemieckie, włoskie i polskie, z polskimi znakami.",
        de: "Vollständige deutsche, italienische und polnische Übersetzungen.",
      },
    ],
  },
  {
    date: "2026-11-17",
    title: { en: "Version 0.2.1", it: "Versione 0.2.1", pl: "Wersja 0.2.1", de: "Version 0.2.1" },
    items: [
      {
        en: "Security: removing a user, changing their role, or resetting their password now takes effect immediately.",
        it: "Sicurezza: eliminare un utente, cambiarne il ruolo o reimpostarne la password ha effetto immediato.",
        pl: "Bezpieczeństwo: usunięcie użytkownika, zmiana jego roli lub reset hasła działają natychmiast.",
        de: "Sicherheit: Das Löschen eines Benutzers, eine Rollenänderung oder ein Passwort-Reset wirken sofort.",
      },
      {
        en: "Repeated failed logins are now rate limited.",
        it: "I tentativi di accesso falliti ripetuti ora sono limitati.",
        pl: "Powtarzające się nieudane logowania są teraz ograniczane.",
        de: "Wiederholte fehlgeschlagene Anmeldungen werden jetzt begrenzt.",
      },
      {
        en: "Only board members can be assigned to a card.",
        it: "Solo i membri della board possono essere assegnati a una card.",
        pl: "Do karty można przypisać tylko członków tablicy.",
        de: "Nur Board-Mitglieder können einer Karte zugewiesen werden.",
      },
      {
        en: "Dependency updates with upstream security fixes.",
        it: "Aggiornamenti delle dipendenze con correzioni di sicurezza.",
        pl: "Aktualizacje zależności z poprawkami bezpieczeństwa.",
        de: "Aktualisierte Abhängigkeiten mit Sicherheitskorrekturen.",
      },
    ],
  },
  {
    date: "2026-06-17",
    title: { en: "Version 0.2.0", it: "Versione 0.2.0", pl: "Wersja 0.2.0", de: "Version 0.2.0" },
    items: [
      {
        en: "Live board updates: changes appear for everyone without a refresh.",
        it: "Aggiornamenti live: le modifiche appaiono a tutti senza ricaricare.",
        pl: "Aktualizacje na żywo: zmiany pojawiają się u wszystkich bez odświeżania.",
        de: "Live-Updates: Änderungen erscheinen bei allen ohne Neuladen.",
      },
      {
        en: "Filter and search the board by title, assignee, tag, priority, and deadline.",
        it: "Filtra e cerca nella board per titolo, assegnatario, tag, priorità e scadenza.",
        pl: "Filtruj i szukaj na tablicy po tytule, osobie, tagu, priorytecie i terminie.",
        de: "Board nach Titel, Zuständigem, Tag, Priorität und Frist filtern und durchsuchen.",
      },
      {
        en: "Markdown in card descriptions and comments.",
        it: "Markdown nelle descrizioni delle card e nei commenti.",
        pl: "Markdown w opisach kart i komentarzach.",
        de: "Markdown in Kartenbeschreibungen und Kommentaren.",
      },
      {
        en: "WIP limits per column and card cover colors.",
        it: "Limiti WIP per colonna e colori di copertina delle card.",
        pl: "Limity WIP dla kolumn i kolory okładek kart.",
        de: "WIP-Limits pro Spalte und Karten-Titelfarben.",
      },
      {
        en: "In-app notifications with @mentions and a live unread badge.",
        it: "Notifiche in-app con @menzioni e badge dei non letti in tempo reale.",
        pl: "Powiadomienia w aplikacji z @wzmiankami i licznikiem nieprzeczytanych na żywo.",
        de: "In-App-Benachrichtigungen mit @Erwähnungen und Live-Zähler für Ungelesene.",
      },
      {
        en: "Reworked card sidebar with direct inline controls.",
        it: "Barra laterale della card rinnovata con controlli inline diretti.",
        pl: "Przebudowany panel karty z bezpośrednimi kontrolkami inline.",
        de: "Überarbeitete Karten-Seitenleiste mit direkten Inline-Steuerelementen.",
      },
    ],
  },
  {
    date: "2026-05-03",
    title: { en: "Initial release", it: "Rilascio iniziale", pl: "Pierwsze wydanie", de: "Erstveröffentlichung" },
    items: [
      {
        en: "Boards, columns, and cards with drag-and-drop.",
        it: "Boards, colonne e cards con trascinamento.",
        pl: "Tablice, kolumny i karty z przeciąganiem.",
        de: "Boards, Spalten und Karten per Drag & Drop.",
      },
      {
        en: "Subtasks, tags, comments, blocking dependencies.",
        it: "Sottoattività, tag, commenti, dipendenze di blocco.",
        pl: "Podzadania, tagi, komentarze, zależności blokujące.",
        de: "Unteraufgaben, Tags, Kommentare, blockierende Abhängigkeiten.",
      },
      {
        en: "User profiles with activity heatmap and session tracking.",
        it: "Profili utente con mappa di attività e tracciamento delle sessioni.",
        pl: "Profile użytkowników z mapą aktywności i sesjami.",
        de: "Benutzerprofile mit Aktivitäts-Heatmap und Sitzungsverfolgung.",
      },
      {
        en: "Admin panel for managing users and roles.",
        it: "Pannello di amministrazione per gestire utenti e ruoli.",
        pl: "Panel administratora do zarządzania użytkownikami.",
        de: "Admin-Bereich zur Verwaltung von Benutzern und Rollen.",
      },
      { en: "PWA with mobile-friendly nav.",
        it: "PWA con navigazione mobile-friendly.",
        pl: "PWA z mobilną nawigacją.",
        de: "PWA mit mobilfreundlicher Navigation.",
      },
    ],
  },
];

export function localizedTitle(entry: ChangelogEntry, locale: Locale): ShownText {
  return localized(entry.title, locale);
}

export function localizedItems(entry: ChangelogEntry, locale: Locale): ShownText[] {
  return entry.items.map((item) => localized(item, locale));
}
