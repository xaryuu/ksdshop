<?php
// "Looking for this card" requests from shoppers. The admin sees them under Card Requests.
require __DIR__ . '/bootstrap.php';
require __DIR__ . '/mailer.php';

const REQ_CONDITIONS = ['', 'NM', 'LP', 'HP'];
const REQ_PER_HOUR = 10;

// Public "Wanted" board: open and found requests grouped by card (closed ones are hidden). Only the card, how many people want it and the
// first name of the newest requester are shown. Contact details, budgets and notes stay private.
if (action() === 'board') {
    $rows = db()->query("SELECT product_id, card_name, set_name, card_number, image, tcgdex_id, condition_pref, qty, name, contact, status, created_at
        FROM card_requests WHERE status IN ('open', 'found') ORDER BY created_at DESC LIMIT 2000")->fetchAll();
    $groups = [];
    foreach ($rows as $r) {
        $key = $r['product_id'] !== null ? 'p' . $r['product_id']
            : ($r['tcgdex_id'] !== '' ? 't' . $r['tcgdex_id'] : 'n' . mb_strtolower($r['card_name'] . '|' . $r['set_name'] . '|' . $r['card_number']));
        if (!isset($groups[$key])) {
            $groups[$key] = ['key' => $key, 'productId' => $r['product_id'] !== null ? (int)$r['product_id'] : null,
                'cardName' => $r['card_name'], 'setName' => $r['set_name'], 'number' => $r['card_number'],
                'image' => $r['image'], 'tcgId' => $r['tcgdex_id'], 'firstName' => mb_substr(explode(' ', trim($r['name']))[0], 0, 20),
                'people' => 0, 'copies' => 0, 'conditions' => [], 'found' => true, 'latest' => $r['created_at'], '_who' => []];
        }
        $g = &$groups[$key];
        if ($r['status'] === 'open') $g['found'] = false; // "found" only once every request for this card is found
        if ($g['image'] === '' && $r['image'] !== '') $g['image'] = $r['image'];
        if ($g['tcgId'] === '' && $r['tcgdex_id'] !== '') $g['tcgId'] = $r['tcgdex_id'];
        if (!isset($g['_who'][$r['contact']])) { $g['_who'][$r['contact']] = 1; $g['people']++; }
        $g['copies'] += (int)$r['qty'];
        if ($r['condition_pref'] !== '' && !in_array($r['condition_pref'], $g['conditions'], true)) $g['conditions'][] = $r['condition_pref'];
        unset($g);
    }
    $out = array_map(function ($g) { unset($g['_who']); return $g; }, array_values($groups));
    json_out(['wanted' => array_slice($out, 0, 500)]);
}

if (action() !== 'create') throw new ApiError('Unknown action', 404);
require_post();

// Simple per-session limit so the form can't be used to flood the shop.
$recent = array_filter($_SESSION['req_times'] ?? [], fn($t) => $t > time() - 3600);
if (count($recent) >= REQ_PER_HOUR) throw new ApiError('You’ve sent a lot of requests. Please try again in an hour.', 429);

$in = input();
$pdo = db();
$user = current_user();

$productId = (int)($in['productId'] ?? 0) ?: null;
if ($productId) {
    $s = $pdo->prepare('SELECT p.name, p.number, p.image, s.name AS set_name FROM products p LEFT JOIN sets s ON s.id = p.set_id WHERE p.id = ?');
    $s->execute([$productId]);
    $p = $s->fetch();
    if (!$p) throw new ApiError('That card is no longer listed. Please describe it instead.', 404);
    [$cardName, $setName, $number] = [$p['name'], (string)$p['set_name'], (string)$p['number']];
    $image = str_starts_with((string)$p['image'], 'https://assets.tcgdex.net/') ? $p['image'] : '';
    $tcgId = '';
} else {
    $cardName = str_in($in, 'cardName', 160, true, 'Card name');
    $setName = str_in($in, 'setName', 120);
    $number = str_in($in, 'number', 20);
    // Picked from the TCGdex search in the form: keep its picture so the shop can see exactly which card.
    $image = tcgdex_image((string)($in['imageUrl'] ?? '')) ?? '';
    $tcgId = str_in($in, 'tcgId', 40);
    if ($tcgId !== '' && !preg_match('/^[A-Za-z0-9.\-]+$/', $tcgId)) $tcgId = '';
}

$condition = one_of(str_in($in, 'condition', 10), REQ_CONDITIONS, 'condition');
$qty = (int)($in['qty'] ?? 1);
if ($qty < 1 || $qty > 20) throw new ApiError('Copies must be between 1 and 20.');
$maxRaw = trim((string)($in['maxPrice'] ?? ''));
$maxPrice = null;
if ($maxRaw !== '') {
    if (!is_numeric($maxRaw) || (float)$maxRaw <= 0 || (float)$maxRaw > 10000000) throw new ApiError('Please enter a valid budget, or leave it blank.');
    $maxPrice = round((float)$maxRaw, 2);
}
$name = str_in($in, 'name', 120, true, 'Your name');
$contact = str_in($in, 'contact', 190, true, 'Email or mobile number');
$phone = preg_replace('/[\s-]/', '', $contact);
if (filter_var($contact, FILTER_VALIDATE_EMAIL)) $contact = strtolower($contact);
elseif (preg_match('/^(09|\+639)\d{9}$/', $phone)) $contact = $phone;
else throw new ApiError('Please enter a valid email address or PH mobile number (e.g. 0917 123 4567).');
$note = str_in($in, 'note', 500);

// Same person asking again for the same card: update the open request instead of adding a duplicate.
$s = $pdo->prepare("SELECT id FROM card_requests WHERE status = 'open' AND contact = ? AND "
    . ($productId ? 'product_id = ?' : 'product_id IS NULL AND card_name = ? AND set_name = ? AND card_number = ?') . ' LIMIT 1');
$s->execute($productId ? [$contact, $productId] : [$contact, $cardName, $setName, $number]);
$existing = $s->fetchColumn();

if ($existing) {
    $pdo->prepare("UPDATE card_requests SET condition_pref = ?, qty = ?, max_price = ?, name = ?, note = ?, card_number = ?,
            image = IF(? = '', image, ?), tcgdex_id = IF(? = '', tcgdex_id, ?) WHERE id = ?")
        ->execute([$condition, $qty, $maxPrice, $name, $note, $number, $image, $image, $tcgId, $tcgId, $existing]);
    json_out(['ok' => true, 'updated' => true, 'id' => (int)$existing]);
}

$pdo->prepare('INSERT INTO card_requests (product_id, card_name, set_name, card_number, image, tcgdex_id, condition_pref, qty, max_price, name, contact, note, user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    ->execute([$productId, $cardName, $setName, $number, $image, $tcgId, $condition, $qty, $maxPrice, $name, $contact, $note, $user['id'] ?? null]);
$id = (int)$pdo->lastInsertId();
$recent[] = time();
$_SESSION['req_times'] = array_values($recent);

// Let the shop know by email. A mail problem must not lose the request, so errors are ignored.
if (mail_configured()) {
    try {
        $card = $cardName . ($setName !== '' ? " ($setName" . ($number !== '' ? " #$number" : '') . ')' : '');
        $lines = [
            "Card: $card",
            'Condition: ' . ($condition ?: 'Any'),
            "Copies: $qty",
            'Budget: ' . ($maxPrice !== null ? '₱' . number_format($maxPrice, 2) . ' each' : 'Not given'),
            "From: $name — $contact",
        ];
        if ($note !== '') $lines[] = "Note: $note";
        $text = "A shopper is looking for a card.\n\n" . implode("\n", $lines) . "\n\nSee all requests in the admin dashboard under Card Requests.";
        $html = '<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2433"><p>A shopper is looking for a card.</p><p>'
            . implode('<br>', array_map(fn($l) => htmlspecialchars($l, ENT_QUOTES, 'UTF-8'), $lines))
            . '</p>' . ($image !== '' ? '<p><img src="' . htmlspecialchars(preg_replace('~/high\.(webp|png|jpg)$~', '/low.$1', $image), ENT_QUOTES, 'UTF-8') . '" alt="" width="180" style="border-radius:8px"></p>' : '')
            . '<p style="color:#6b7285">See all requests in the admin dashboard under <b>Card Requests</b>.</p></div>';
        send_mail(SMTP_USER, "Card request: $cardName", $text, $html);
    } catch (Throwable $e) { /* ignore */ }
}

json_out(['ok' => true, 'updated' => false, 'id' => $id]);
