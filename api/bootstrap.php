<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';

final class ApiError extends Exception
{
    public function __construct(string $message, public int $status = 400)
    {
        parent::__construct($message);
    }
}

ini_set('display_errors', '0');
date_default_timezone_set('Asia/Manila');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

set_exception_handler(function (Throwable $e) {
    if ($e instanceof ApiError) json_out(['error' => $e->getMessage()], $e->status);
    error_log('[ksdshop] ' . $e);
    json_out(['error' => 'Server error. Please try again.'], 500);
});

session_name('KSDSESS');
session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax']);
session_start();
if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(16));

// ---------- reference values (kept in sync with assets/js/data.js) ----------
const RARITIES = ['Common', 'Uncommon', 'Rare', 'Holo Rare', 'Double Rare', 'ACE SPEC Rare', 'Shiny Rare', 'Ultra Rare',
    'Illustration Rare', 'Special Illustration Rare', 'Hyper Rare', 'Alternate Art Secret', 'Promo', 'Sealed Product'];
const CARD_TYPES = ['Pokémon', 'Trainer – Supporter', 'Trainer – Item', 'Trainer – Pokémon Tool', 'Trainer – Stadium',
    'Basic Energy', 'Special Energy', 'Sealed Product'];
const CONDITIONS = ['NM', 'LP', 'HP'];
const PRINTINGS = ['Normal', 'Holofoil', 'Reverse Holofoil', 'Cosmos Holofoil', 'Poké Ball', '1st Edition', 'Unlimited'];
const ENERGY_TYPES = ['Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal', 'Dragon', 'Colorless', 'Trainer', 'Sealed'];
const ORDER_STATUSES = ['pending', 'paid', 'packed', 'shipped', 'delivered', 'cancelled'];

// ---------- helpers ----------
function json_out(mixed $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function input(): array
{
    static $in = null;
    if ($in !== null) return $in;
    $ct = $_SERVER['CONTENT_TYPE'] ?? '';
    if (str_contains($ct, 'application/json')) {
        $in = json_decode(file_get_contents('php://input') ?: '[]', true);
        if (!is_array($in)) $in = [];
    } else {
        $in = $_POST;
    }
    return $in;
}

function action(): string { return (string)($_GET['action'] ?? ''); }

function require_post(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') throw new ApiError('Method not allowed', 405);
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    if (!is_string($token) || !hash_equals($_SESSION['csrf'], $token)) {
        throw new ApiError('Your session expired. Please refresh the page and try again.', 419);
    }
}

function str_in(array $in, string $key, int $max = 255, bool $required = false, string $label = ''): string
{
    $v = trim((string)($in[$key] ?? ''));
    if ($required && $v === '') throw new ApiError(($label ?: ucfirst($key)) . ' is required.');
    return mb_substr($v, 0, $max);
}

function one_of(string $v, array $allowed, string $label, bool $nullable = false): ?string
{
    if ($nullable && $v === '') return null;
    if (!in_array($v, $allowed, true)) throw new ApiError("Invalid $label.");
    return $v;
}

function current_user(): ?array
{
    static $user = false;
    if ($user !== false) return $user;
    $user = null;
    if (!empty($_SESSION['uid'])) {
        $s = db()->prepare('SELECT id, name, email, phone, role, email_verified_at, created_at FROM users WHERE id = ?');
        $s->execute([$_SESSION['uid']]);
        $user = $s->fetch() ?: null;
    }
    return $user;
}

function require_admin(): array
{
    $u = current_user();
    if (!$u || $u['role'] !== 'admin') throw new ApiError('Please sign in as an admin.', 401);
    return $u;
}

function public_user(?array $u): ?array
{
    return $u ? ['id' => (int)$u['id'], 'name' => $u['name'], 'email' => $u['email'], 'phone' => $u['phone'], 'role' => $u['role']] : null;
}

// ---------- database ----------
function db(): PDO
{
    static $pdo = null;
    if ($pdo) return $pdo;
    try {
        $pdo = new PDO('mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';charset=utf8mb4', DB_USER, DB_PASS, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
    } catch (PDOException $e) {
        error_log('[ksdshop] DB connect failed: ' . $e->getMessage());
        throw new ApiError('Cannot connect to the database. Is MySQL running in XAMPP?', 503);
    }
    $pdo->exec("SET time_zone = '+08:00'"); // timestamps are Philippine time
    $pdo->exec('CREATE DATABASE IF NOT EXISTS `' . DB_NAME . '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    $pdo->exec('USE `' . DB_NAME . '`');
    migrate($pdo);
    return $pdo;
}

function migrate(PDO $pdo): void
{
    $version = 10;
    $pdo->exec('CREATE TABLE IF NOT EXISTS meta (k VARCHAR(40) PRIMARY KEY, v VARCHAR(255) NOT NULL) ENGINE=InnoDB');
    $cur = (int)($pdo->query("SELECT v FROM meta WHERE k = 'schema_version'")->fetchColumn() ?: 0);
    if ($cur >= $version) return;

    $pdo->exec("CREATE TABLE IF NOT EXISTS sets (
        id VARCHAR(20) PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        code VARCHAR(12) NOT NULL,
        release_date DATE NULL,
        total INT NOT NULL DEFAULT 0,
        series VARCHAR(60) NOT NULL DEFAULT 'Other',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(160) NOT NULL,
        set_id VARCHAR(20) NOT NULL,
        number VARCHAR(20) NOT NULL DEFAULT '',
        rarity VARCHAR(40) NOT NULL,
        card_type VARCHAR(40) NOT NULL,
        energy_type VARCHAR(20) NOT NULL DEFAULT 'Colorless',
        card_condition VARCHAR(4) NULL,
        printing VARCHAR(30) NULL,
        price DECIMAL(10,2) NOT NULL,
        stock INT NOT NULL DEFAULT 0,
        image VARCHAR(255) NULL,
        description TEXT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_set (set_id), INDEX idx_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(190) NOT NULL UNIQUE,
        phone VARCHAR(20) NOT NULL DEFAULT '',
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('customer','admin') NOT NULL DEFAULT 'customer',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS orders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_no VARCHAR(16) NOT NULL UNIQUE,
        user_id INT NULL,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(190) NOT NULL,
        phone VARCHAR(20) NOT NULL,
        address VARCHAR(255) NOT NULL,
        city VARCHAR(100) NOT NULL,
        province VARCHAR(100) NOT NULL,
        zip VARCHAR(10) NOT NULL DEFAULT '',
        delivery VARCHAR(40) NOT NULL,
        payment VARCHAR(40) NOT NULL,
        notes TEXT NULL,
        subtotal DECIMAL(10,2) NOT NULL,
        shipping DECIMAL(10,2) NOT NULL,
        total DECIMAL(10,2) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        lbc_tracking VARCHAR(40) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_status (status), INDEX idx_email (email),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS order_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_id INT NOT NULL,
        product_id INT NULL,
        name VARCHAR(160) NOT NULL,
        meta VARCHAR(160) NOT NULL DEFAULT '',
        image VARCHAR(255) NULL,
        price DECIMAL(10,2) NOT NULL,
        qty INT NOT NULL,
        FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS order_events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_id INT NOT NULL,
        status VARCHAR(20) NOT NULL,
        note VARCHAR(255) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // What shoppers currently want: live carts and wishlists, keyed by an anonymous visitor id.
    $pdo->exec("CREATE TABLE IF NOT EXISTS visitors (
        id CHAR(32) PRIMARY KEY,
        user_id INT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS visitor_items (
        visitor_id CHAR(32) NOT NULL,
        product_id INT NOT NULL,
        kind ENUM('cart','wish') NOT NULL,
        qty INT NOT NULL DEFAULT 1,
        added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (visitor_id, product_id, kind),
        FOREIGN KEY (visitor_id) REFERENCES visitors(id) ON DELETE CASCADE,
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // v2: card illustrator (artist), used for "browse by illustrator" in the shop.
    $pdo->exec("ALTER TABLE products ADD COLUMN IF NOT EXISTS illustrator VARCHAR(120) NOT NULL DEFAULT '' AFTER description");
    $pdo->exec('CREATE INDEX IF NOT EXISTS idx_illustrator ON products (illustrator)');

    // v3: email verification (6-digit code) before a customer account is created.
    $pdo->exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP NULL DEFAULT NULL AFTER role');
    $pdo->exec("CREATE TABLE IF NOT EXISTS email_verifications (
        email VARCHAR(190) PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        phone VARCHAR(20) NOT NULL DEFAULT '',
        password_hash VARCHAR(255) NOT NULL,
        code_hash VARCHAR(255) NOT NULL,
        attempts INT NOT NULL DEFAULT 0,
        sends INT NOT NULL DEFAULT 1,
        expires_at DATETIME NOT NULL,
        last_sent_at DATETIME NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // v4: "Looking for this card" requests from shoppers.
    $pdo->exec("CREATE TABLE IF NOT EXISTS card_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NULL,
        card_name VARCHAR(160) NOT NULL,
        set_name VARCHAR(120) NOT NULL DEFAULT '',
        card_number VARCHAR(20) NOT NULL DEFAULT '',
        condition_pref VARCHAR(10) NOT NULL DEFAULT '',
        qty INT NOT NULL DEFAULT 1,
        max_price DECIMAL(10,2) NULL,
        name VARCHAR(120) NOT NULL,
        contact VARCHAR(190) NOT NULL,
        note VARCHAR(500) NOT NULL DEFAULT '',
        user_id INT NULL,
        status ENUM('open','found','closed') NOT NULL DEFAULT 'open',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_req_status (status, created_at),
        INDEX idx_req_product (product_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // v5: requests can carry the TCGdex card picture the shopper picked.
    $pdo->exec("ALTER TABLE card_requests ADD COLUMN IF NOT EXISTS image VARCHAR(255) NOT NULL DEFAULT '' AFTER card_number");
    $pdo->exec("ALTER TABLE card_requests ADD COLUMN IF NOT EXISTS tcgdex_id VARCHAR(40) NOT NULL DEFAULT '' AFTER image");

    $pdo->exec('ALTER TABLE meta MODIFY v TEXT NOT NULL'); // long settings, e.g. preorder payment instructions
    // v6: preorders. The customer picks cards; the admin prices them and sends an invoice; the customer pays.
    $pdo->exec("CREATE TABLE IF NOT EXISTS preorders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        preorder_no VARCHAR(20) NOT NULL UNIQUE,
        user_id INT NOT NULL,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(190) NOT NULL,
        phone VARCHAR(20) NOT NULL DEFAULT '',
        note VARCHAR(1000) NOT NULL DEFAULT '',
        status ENUM('pending','invoiced','payment_submitted','paid','completed','declined','cancelled') NOT NULL DEFAULT 'pending',
        subtotal DECIMAL(12,2) NOT NULL DEFAULT 0,
        shipping DECIMAL(10,2) NOT NULL DEFAULT 0,
        total DECIMAL(12,2) NOT NULL DEFAULT 0,
        due_date DATE NULL,
        instructions TEXT NULL,
        admin_note VARCHAR(1000) NOT NULL DEFAULT '',
        payment_method VARCHAR(40) NOT NULL DEFAULT '',
        payment_ref VARCHAR(100) NOT NULL DEFAULT '',
        invoiced_at DATETIME NULL,
        paid_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_po_status (status, created_at),
        INDEX idx_po_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $pdo->exec("CREATE TABLE IF NOT EXISTS preorder_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        preorder_id INT NOT NULL,
        card_name VARCHAR(160) NOT NULL,
        set_name VARCHAR(120) NOT NULL DEFAULT '',
        card_number VARCHAR(20) NOT NULL DEFAULT '',
        image VARCHAR(255) NOT NULL DEFAULT '',
        tcgdex_id VARCHAR(40) NOT NULL DEFAULT '',
        condition_pref VARCHAR(10) NOT NULL DEFAULT 'NM',
        qty INT NOT NULL DEFAULT 1,
        unit_price DECIMAL(10,2) NULL,
        INDEX idx_poi_po (preorder_id),
        CONSTRAINT fk_poi_po FOREIGN KEY (preorder_id) REFERENCES preorders (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // v7: preorders come from TCGplayer / eBay links; the customer gives a delivery address when paying.
    $pdo->exec("ALTER TABLE preorder_items ADD COLUMN IF NOT EXISTS link VARCHAR(500) NOT NULL DEFAULT '' AFTER card_name");
    $pdo->exec("ALTER TABLE preorders ADD COLUMN IF NOT EXISTS address VARCHAR(500) NOT NULL DEFAULT '' AFTER phone");

    // v8: a found card request can be invoiced. It becomes a preorder linked to the request; a shopper without an
    // account yet has user_id NULL until they sign in with the same email (then it is theirs).
    $pdo->exec('ALTER TABLE preorders MODIFY user_id INT NULL');
    $pdo->exec('ALTER TABLE preorders ADD COLUMN IF NOT EXISTS request_id INT NULL AFTER user_id');

    // v9: customer notifications, shown in their account (bell in the header). Made by database triggers so every
    // way stock or a request changes is covered: admin edits, imports, orders, cancellations.
    //   in_stock: a card someone wants (wishlist, cart or open request) is back in stock
    //   bought:   someone else bought a card they want ("only N left" / "sold out")
    //   found:    the shop marked their card request found (with the invoice number when there is one)
    $pdo->exec("CREATE TABLE IF NOT EXISTS notifications (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        kind VARCHAR(20) NOT NULL,
        title VARCHAR(200) NOT NULL,
        body VARCHAR(500) NOT NULL DEFAULT '',
        product_id INT NULL,
        request_id INT NULL,
        preorder_no VARCHAR(20) NOT NULL DEFAULT '',
        image VARCHAR(255) NOT NULL DEFAULT '',
        read_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_notif_user (user_id, read_at, id),
        CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // Everyone signed in who wants product p_pid, except p_exclude (the buyer). One unread notice per card and kind:
    // a newer event refreshes it instead of piling up. Errors are swallowed so a notice can never block an order.
    $wanters = "SELECT v.user_id AS uid FROM visitor_items vi JOIN visitors v ON v.id = vi.visitor_id WHERE vi.product_id = p_pid AND v.user_id IS NOT NULL
        UNION SELECT COALESCE(r.user_id, (SELECT u.id FROM users u WHERE u.email = r.contact LIMIT 1)) FROM card_requests r WHERE r.product_id = p_pid AND r.status = 'open'";
    $pdo->exec('DROP PROCEDURE IF EXISTS ksd_notify_product');
    $pdo->exec("CREATE PROCEDURE ksd_notify_product(IN p_kind VARCHAR(20), IN p_pid INT, IN p_exclude INT, IN p_title VARCHAR(200), IN p_body VARCHAR(500), IN p_image VARCHAR(255))
    BEGIN
        DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN END;
        UPDATE notifications n JOIN ($wanters) rc ON rc.uid = n.user_id
           SET n.title = p_title, n.body = p_body, n.image = p_image, n.created_at = NOW()
         WHERE n.read_at IS NULL AND n.kind COLLATE utf8mb4_bin = p_kind COLLATE utf8mb4_bin AND n.product_id = p_pid AND (p_exclude IS NULL OR n.user_id <> p_exclude);
        INSERT INTO notifications (user_id, kind, title, body, product_id, image)
        SELECT DISTINCT rc.uid, p_kind, p_title, p_body, p_pid, p_image FROM ($wanters) rc
         WHERE rc.uid IS NOT NULL AND (p_exclude IS NULL OR rc.uid <> p_exclude)
           AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = rc.uid AND n.read_at IS NULL AND n.kind COLLATE utf8mb4_bin = p_kind COLLATE utf8mb4_bin AND n.product_id = p_pid);
    END");
    $pdo->exec('DROP TRIGGER IF EXISTS ksd_products_notify');
    $pdo->exec("CREATE TRIGGER ksd_products_notify AFTER UPDATE ON products FOR EACH ROW
    BEGIN
        IF NEW.stock > 0 AND NEW.is_active AND (OLD.stock = 0 OR NOT OLD.is_active) THEN
            CALL ksd_notify_product('in_stock', NEW.id, NULL, LEFT(CONCAT(NEW.name, ' is back in stock'), 200),
                CONCAT(NEW.stock, ' available now. Grab it before it’s gone!'), COALESCE(NEW.image, ''));
        END IF;
    END");
    $pdo->exec('DROP TRIGGER IF EXISTS ksd_order_items_notify');
    $pdo->exec("CREATE TRIGGER ksd_order_items_notify AFTER INSERT ON order_items FOR EACH ROW
    BEGIN
        DECLARE v_left INT;
        IF NEW.product_id IS NOT NULL THEN
            SET v_left = (SELECT stock FROM products WHERE id = NEW.product_id) - NEW.qty; -- stock is lowered right after this row
            CALL ksd_notify_product('bought', NEW.product_id, (SELECT user_id FROM orders WHERE id = NEW.order_id),
                LEFT(CONCAT('Someone just bought ', NEW.name), 200),
                IF(v_left <= 0, 'It just sold out. Tap “Looking for this” and we’ll try to find you another copy.',
                   CONCAT('Only ', v_left, ' left in stock. Get yours before it’s gone!')), COALESCE(NEW.image, ''));
        END IF;
    END");
    $pdo->exec('DROP PROCEDURE IF EXISTS ksd_notify_found');
    $pdo->exec("CREATE PROCEDURE ksd_notify_found(IN p_rid INT)
    BEGIN
        DECLARE v_uid INT; DECLARE v_no VARCHAR(20); DECLARE v_card VARCHAR(160); DECLARE v_img VARCHAR(255);
        DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN END;
        SET v_uid = (SELECT COALESCE(r.user_id, (SELECT u.id FROM users u WHERE u.email = r.contact LIMIT 1)) FROM card_requests r WHERE r.id = p_rid);
        IF v_uid IS NOT NULL THEN
            SET v_no = COALESCE((SELECT preorder_no FROM preorders WHERE request_id = p_rid ORDER BY id DESC LIMIT 1), '');
            SET v_card = (SELECT card_name FROM card_requests WHERE id = p_rid);
            SET v_img = (SELECT COALESCE(NULLIF(r.image, ''), p.image, '') FROM card_requests r LEFT JOIN products p ON p.id = r.product_id WHERE r.id = p_rid);
            INSERT INTO notifications (user_id, kind, title, body, request_id, product_id, preorder_no, image)
            VALUES (v_uid, 'found', LEFT(CONCAT('We found ', v_card, '!'), 200),
                IF(v_no <> '', CONCAT('Your invoice ', v_no, ' is ready under My preorders. Pay it and enter your delivery address.'),
                   'The card you asked us to find is available. We’ll contact you about it soon.'),
                p_rid, (SELECT product_id FROM card_requests WHERE id = p_rid), v_no, COALESCE(v_img, ''));
        END IF;
    END");
    $pdo->exec('DROP TRIGGER IF EXISTS ksd_requests_notify');
    $pdo->exec("CREATE TRIGGER ksd_requests_notify AFTER UPDATE ON card_requests FOR EACH ROW
    BEGIN
        IF NEW.status = 'found' AND OLD.status <> 'found' THEN CALL ksd_notify_found(NEW.id); END IF;
    END");

    // v10: LBC tracking for preorders (new "shipped" step: paid → shipped → completed), and a "shipped" notification
    // with the tracking number whenever the shop adds or changes one on an order or a preorder.
    $pdo->exec("ALTER TABLE preorders MODIFY status ENUM('pending','invoiced','payment_submitted','paid','shipped','completed','declined','cancelled') NOT NULL DEFAULT 'pending'");
    $pdo->exec("ALTER TABLE preorders ADD COLUMN IF NOT EXISTS lbc_tracking VARCHAR(40) NOT NULL DEFAULT '' AFTER payment_ref");
    $pdo->exec('ALTER TABLE preorders ADD COLUMN IF NOT EXISTS shipped_at DATETIME NULL AFTER paid_at');
    $pdo->exec("ALTER TABLE notifications ADD COLUMN IF NOT EXISTS order_no VARCHAR(16) NOT NULL DEFAULT '' AFTER preorder_no");
    // One notice per order/preorder: a corrected tracking number refreshes the unread one.
    $pdo->exec('DROP PROCEDURE IF EXISTS ksd_notify_shipped');
    $pdo->exec("CREATE PROCEDURE ksd_notify_shipped(IN p_uid INT, IN p_order_no VARCHAR(16), IN p_preorder_no VARCHAR(20), IN p_title VARCHAR(200), IN p_body VARCHAR(500), IN p_image VARCHAR(255))
    BEGIN
        DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN END;
        IF p_uid IS NOT NULL THEN
            UPDATE notifications SET title = p_title, body = p_body, image = p_image, created_at = NOW()
             WHERE user_id = p_uid AND read_at IS NULL AND kind = 'shipped'
               AND order_no COLLATE utf8mb4_bin = p_order_no COLLATE utf8mb4_bin AND preorder_no COLLATE utf8mb4_bin = p_preorder_no COLLATE utf8mb4_bin;
            IF ROW_COUNT() = 0 THEN
                INSERT INTO notifications (user_id, kind, title, body, order_no, preorder_no, image) VALUES (p_uid, 'shipped', p_title, p_body, p_order_no, p_preorder_no, p_image);
            END IF;
        END IF;
    END");
    $pdo->exec('DROP TRIGGER IF EXISTS ksd_orders_notify');
    $pdo->exec("CREATE TRIGGER ksd_orders_notify AFTER UPDATE ON orders FOR EACH ROW
    BEGIN
        IF NEW.lbc_tracking <> '' AND NEW.lbc_tracking <> OLD.lbc_tracking AND NEW.status <> 'cancelled' THEN
            CALL ksd_notify_shipped(
                COALESCE(NEW.user_id, (SELECT u.id FROM users u WHERE u.email = NEW.email AND u.email_verified_at IS NOT NULL LIMIT 1)),
                NEW.order_no, '', CONCAT('Order ', NEW.order_no, ' is on the way'),
                CONCAT('Shipped by LBC. Tracking number: ', NEW.lbc_tracking, '. Tap to see it and track your parcel.'),
                COALESCE((SELECT image FROM order_items WHERE order_id = NEW.id ORDER BY id LIMIT 1), ''));
        END IF;
    END");
    $pdo->exec('DROP TRIGGER IF EXISTS ksd_preorders_notify');
    $pdo->exec("CREATE TRIGGER ksd_preorders_notify AFTER UPDATE ON preorders FOR EACH ROW
    BEGIN
        IF NEW.lbc_tracking <> '' AND NEW.lbc_tracking <> OLD.lbc_tracking AND NEW.status IN ('shipped', 'completed') THEN
            CALL ksd_notify_shipped(NEW.user_id, '', NEW.preorder_no, CONCAT('Preorder ', NEW.preorder_no, ' is on the way'),
                CONCAT('Shipped by LBC. Tracking number: ', NEW.lbc_tracking, '. Tap to see it and track your parcel.'),
                COALESCE((SELECT image FROM preorder_items WHERE preorder_id = NEW.id AND image <> '' ORDER BY id LIMIT 1), ''));
        END IF;
    END");

    $pdo->prepare("REPLACE INTO meta (k, v) VALUES ('schema_version', ?)")->execute([(string)$version]);
}

/** Accepts only card images hosted on the TCGdex CDN, e.g. https://assets.tcgdex.net/en/sv/sv08/238/high.webp */
function tcgdex_image(string $url): ?string
{
    $url = trim($url);
    if ($url === '' || strlen($url) > 250) return null;
    if (!preg_match('~^https://assets\.tcgdex\.net/[a-z]{2}(?:-[a-z]{2})?/[A-Za-z0-9._/-]+/(?:high|low)\.(?:webp|png|jpg)$~', $url) || str_contains($url, '..')) {
        throw new ApiError('Card image must come from TCGdex.');
    }
    return $url;
}

/** A TCGplayer or eBay listing link for a preorder line. Adds https:// when the customer left it off. */
function listing_link(string $url): string
{
    $url = trim($url);
    if ($url === '') throw new ApiError('Paste the TCGplayer or eBay link for every card.');
    if (!preg_match('~^https?://~i', $url)) $url = 'https://' . $url;
    if (strlen($url) > 500 || preg_match('/\s/', $url) || !filter_var($url, FILTER_VALIDATE_URL)) {
        throw new ApiError('One of the links doesn’t look right. Copy it from the address bar of the TCGplayer or eBay page.');
    }
    $host = strtolower((string)parse_url($url, PHP_URL_HOST));
    if (!preg_match('/(^|\.)(tcgplayer\.com|ebay\.[a-z]{2,3}(\.[a-z]{2})?)$/', $host)) throw new ApiError('Only TCGplayer and eBay links can be preordered.');
    return $url;
}

/** Preorders are bought from TCGplayer / eBay after payment, so delivery takes a while. Shown to customers. */
const PO_DELIVERY_NOTE = 'Your cards usually arrive about 2–3 weeks after your payment is confirmed, because we order them from TCGplayer or eBay and ship them to the Philippines.';

// ---------- shared shapes ----------
const PO_PAYMENT_METHODS = ['GCash', 'Maya', 'Bank Transfer'];

function new_preorder_no(PDO $pdo): string
{
    $chk = $pdo->prepare('SELECT 1 FROM preorders WHERE preorder_no = ?');
    do {
        $no = 'PO-' . strtoupper(substr(str_pad(base_convert(bin2hex(random_bytes(5)), 16, 36), 7, '0', STR_PAD_LEFT), 0, 7));
        $chk->execute([$no]);
    } while ($chk->fetchColumn());
    return $no;
}

function preorder_out(array $o): array
{
    $s = db()->prepare('SELECT * FROM preorder_items WHERE preorder_id = ? ORDER BY id');
    $s->execute([$o['id']]);
    return [
        'id' => (int)$o['id'], 'preorderNo' => $o['preorder_no'], 'userId' => $o['user_id'] !== null ? (int)$o['user_id'] : null,
        'requestId' => ($o['request_id'] ?? null) !== null ? (int)$o['request_id'] : null,
        'name' => $o['name'], 'email' => $o['email'], 'phone' => $o['phone'], 'address' => $o['address'] ?? '', 'note' => $o['note'],
        'status' => $o['status'], 'subtotal' => (float)$o['subtotal'], 'shipping' => (float)$o['shipping'], 'total' => (float)$o['total'],
        'dueDate' => $o['due_date'] ?? '', 'instructions' => $o['instructions'] ?? '', 'adminNote' => $o['admin_note'],
        'paymentMethod' => $o['payment_method'], 'paymentRef' => $o['payment_ref'], 'lbcTracking' => $o['lbc_tracking'] ?? '',
        'created' => $o['created_at'], 'updated' => $o['updated_at'], 'invoiced' => $o['invoiced_at'], 'paid' => $o['paid_at'], 'shipped' => $o['shipped_at'] ?? null,
        'items' => array_map(fn($i) => [
            'id' => (int)$i['id'], 'cardName' => $i['card_name'], 'link' => $i['link'] ?? '', 'setName' => $i['set_name'], 'number' => $i['card_number'],
            'image' => $i['image'], 'tcgId' => $i['tcgdex_id'], 'condition' => $i['condition_pref'], 'qty' => (int)$i['qty'],
            'unitPrice' => $i['unit_price'] !== null ? (float)$i['unit_price'] : null,
        ], $s->fetchAll()),
    ];
}

/** Link to the shop's "My preorders" screen, for emails. */
function shop_url(string $query = ''): string
{
    $host = $_SERVER['HTTP_HOST'] ?? 'localhost';
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off');
    $base = rtrim(str_replace(chr(92), '/', dirname(dirname($_SERVER['SCRIPT_NAME'] ?? '/api/x.php'))), '/');
    return ($https ? 'https' : 'http') . "://$host$base/" . ($query !== '' ? "?$query" : '');
}

const PRODUCT_SELECT = 'SELECT p.*, s.name AS set_name, s.code AS set_code, s.total AS set_total, s.release_date
    FROM products p LEFT JOIN sets s ON s.id = p.set_id';

function product_out(array $r): array
{
    return [
        'id' => (int)$r['id'],
        'name' => $r['name'],
        'set' => $r['set_id'],
        'setName' => $r['set_name'] ?? $r['set_id'],
        'setCode' => $r['set_code'] ?? strtoupper($r['set_id']),
        'number' => $r['number'],
        'total' => (int)($r['set_total'] ?? 0),
        'date' => $r['release_date'] ?? '',
        'rarity' => $r['rarity'],
        'cardType' => $r['card_type'],
        'energy' => $r['energy_type'],
        'condition' => $r['card_condition'],
        'printing' => $r['printing'],
        'price' => (float)$r['price'],
        'stock' => (int)$r['stock'],
        'image' => $r['image'],
        'description' => $r['description'] ?? '',
        'illustrator' => $r['illustrator'] ?? '',
        'active' => (bool)$r['is_active'],
    ];
}

function set_out(array $r): array
{
    return ['id' => $r['id'], 'name' => $r['name'], 'code' => $r['code'], 'date' => $r['release_date'] ?? '',
        'total' => (int)$r['total'], 'series' => $r['series']];
}

function product_meta(array $p): string
{
    if ($p['card_type'] === 'Sealed Product') return ($p['set_name'] ?? '') . ' · Sealed';
    return trim(($p['set_code'] ?? '') . ' ' . $p['number']) . ' · ' . $p['card_condition'] . ' · ' . $p['printing'];
}

function order_out(array $o, bool $withItems = true): array
{
    $out = [
        'id' => (int)$o['id'], 'orderNo' => $o['order_no'], 'name' => $o['name'], 'email' => $o['email'], 'phone' => $o['phone'],
        'address' => $o['address'], 'city' => $o['city'], 'province' => $o['province'], 'zip' => $o['zip'],
        'delivery' => $o['delivery'], 'payment' => $o['payment'], 'notes' => $o['notes'] ?? '',
        'subtotal' => (float)$o['subtotal'], 'shipping' => (float)$o['shipping'], 'total' => (float)$o['total'],
        'status' => $o['status'], 'lbcTracking' => $o['lbc_tracking'], 'created' => $o['created_at'], 'updated' => $o['updated_at'],
        'userId' => $o['user_id'] !== null ? (int)$o['user_id'] : null,
    ];
    if (isset($o['item_count'])) $out['itemCount'] = (int)$o['item_count'];
    if ($withItems) {
        $s = db()->prepare('SELECT product_id, name, meta, image, price, qty FROM order_items WHERE order_id = ? ORDER BY id');
        $s->execute([$o['id']]);
        $out['items'] = array_map(fn($i) => ['productId' => $i['product_id'] !== null ? (int)$i['product_id'] : null, 'name' => $i['name'],
            'meta' => $i['meta'], 'image' => $i['image'], 'price' => (float)$i['price'], 'qty' => (int)$i['qty']], $s->fetchAll());
        $s = db()->prepare('SELECT status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id');
        $s->execute([$o['id']]);
        $out['events'] = array_map(fn($e) => ['status' => $e['status'], 'note' => $e['note'], 'at' => $e['created_at']], $s->fetchAll());
    }
    return $out;
}
