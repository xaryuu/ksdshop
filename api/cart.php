<?php
// Syncs a shopper's cart and wishlist so the admin dashboard can see what customers want.
require __DIR__ . '/bootstrap.php';

if (action() !== 'sync') throw new ApiError('Unknown action', 404);
require_post();

$in = input();
$visitor = (string)($in['visitor'] ?? '');
if (!preg_match('/^[a-f0-9]{32}$/', $visitor)) throw new ApiError('Invalid visitor id.');

$cart = is_array($in['cart'] ?? null) ? $in['cart'] : [];
$wish = is_array($in['wish'] ?? null) ? $in['wish'] : [];

$rows = [];
foreach (array_slice($cart, 0, 200, true) as $pid => $qty) {
    $pid = (int)$pid; $qty = (int)$qty;
    if ($pid > 0 && $qty > 0) $rows[] = [$pid, 'cart', min($qty, 999)];
}
foreach (array_slice($wish, 0, 200) as $pid) {
    $pid = (int)$pid;
    if ($pid > 0) $rows[] = [$pid, 'wish', 1];
}

$pdo = db();
$pdo->beginTransaction();
$uid = current_user()['id'] ?? null;
$pdo->prepare('INSERT INTO visitors (id, user_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE user_id = COALESCE(VALUES(user_id), user_id), updated_at = CURRENT_TIMESTAMP')
    ->execute([$visitor, $uid]);

// Keep the original "added" time for items that are still there.
$existing = $pdo->prepare('SELECT product_id, kind, added_at FROM visitor_items WHERE visitor_id = ?');
$existing->execute([$visitor]);
$added = [];
foreach ($existing->fetchAll() as $r) $added[$r['product_id'] . $r['kind']] = $r['added_at'];

$pdo->prepare('DELETE FROM visitor_items WHERE visitor_id = ?')->execute([$visitor]);
if ($rows) {
    $ids = array_values(array_unique(array_column($rows, 0)));
    $valid = $pdo->prepare('SELECT id FROM products WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')');
    $valid->execute($ids);
    $validIds = array_flip(array_map('intval', $valid->fetchAll(PDO::FETCH_COLUMN)));
    $ins = $pdo->prepare('INSERT INTO visitor_items (visitor_id, product_id, kind, qty, added_at) VALUES (?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))');
    foreach ($rows as [$pid, $kind, $qty]) {
        if (isset($validIds[$pid])) $ins->execute([$visitor, $pid, $kind, $qty, $added[$pid . $kind] ?? null]);
    }
}
$pdo->commit();
json_out(['ok' => true]);
