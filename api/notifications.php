<?php
// The signed-in customer's notifications (made by database triggers, see migrate() v9):
// a wanted card is back in stock, someone bought a card they want, or the shop found their card request.
require __DIR__ . '/bootstrap.php';

$u = current_user();
if (!$u) throw new ApiError('Please sign in to see your notifications.', 401);
$pdo = db();

switch (action()) {
    case 'mine':
        $s = $pdo->prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50');
        $s->execute([$u['id']]);
        $c = $pdo->prepare('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL');
        $c->execute([$u['id']]);
        json_out([
            'unread' => (int)$c->fetchColumn(),
            'notifications' => array_map(fn($n) => [
                'id' => (int)$n['id'], 'kind' => $n['kind'], 'title' => $n['title'], 'body' => $n['body'],
                'productId' => $n['product_id'] !== null ? (int)$n['product_id'] : null,
                'requestId' => $n['request_id'] !== null ? (int)$n['request_id'] : null,
                'preorderNo' => $n['preorder_no'], 'orderNo' => $n['order_no'] ?? '', 'image' => $n['image'],
                'read' => $n['read_at'] !== null, 'created' => $n['created_at'],
            ], $s->fetchAll()),
        ]);

    case 'read':
        // { id } marks one as read; { all: true } marks them all.
        require_post();
        $in = input();
        if (!empty($in['all'])) {
            $pdo->prepare('UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL')->execute([$u['id']]);
        } else {
            $pdo->prepare('UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND id = ? AND read_at IS NULL')->execute([$u['id'], (int)($in['id'] ?? 0)]);
        }
        json_out(['ok' => true]);

    default:
        throw new ApiError('Unknown action', 404);
}
