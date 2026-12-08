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
    $version = 5;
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

// ---------- shared shapes ----------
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
