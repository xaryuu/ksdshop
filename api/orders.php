<?php
// Customer-facing orders: place, track, list my orders.
require __DIR__ . '/bootstrap.php';

function owns_order(array $u, array $o): bool
{
    if ($o['user_id'] !== null) return (int)$o['user_id'] === (int)$u['id'];
    return !empty($u['email_verified_at']) && strtolower($o['email']) === strtolower($u['email']);
}

function new_order_no(PDO $pdo): string
{
    $chk = $pdo->prepare('SELECT 1 FROM orders WHERE order_no = ?');
    do {
        $no = 'KSD-' . strtoupper(substr(str_pad(base_convert(bin2hex(random_bytes(5)), 16, 36), 7, '0', STR_PAD_LEFT), 0, 7));
        $chk->execute([$no]);
    } while ($chk->fetchColumn());
    return $no;
}

switch (action()) {
    case 'place':
        require_post();
        $in = input();
        $name = str_in($in, 'name', 120, true, 'Full name');
        $email = strtolower(str_in($in, 'email', 190, true, 'Email'));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) throw new ApiError('Please enter a valid email address.');
        $phone = preg_replace('/[\s-]/', '', str_in($in, 'phone', 20, true, 'Mobile number'));
        if (!preg_match('/^(09|\+639)\d{9}$/', $phone)) throw new ApiError('Please enter a valid PH mobile number (e.g. 0917 123 4567).');
        $address = str_in($in, 'address', 255, true, 'Street address');
        $city = str_in($in, 'city', 100, true, 'City / Municipality');
        $province = str_in($in, 'province', 100, true, 'Province');
        $zip = str_in($in, 'zip', 10);
        $delivery = one_of(str_in($in, 'delivery', 40), ['LBC Door-to-door', 'LBC Branch pick-up'], 'delivery option');
        $payment = one_of(str_in($in, 'payment', 40), ['GCash', 'Maya', 'Bank Transfer'], 'payment method');
        $notes = str_in($in, 'notes', 1000);
        $visitor = (string)($in['visitor'] ?? '');

        $items = [];
        foreach ((array)($in['items'] ?? []) as $it) {
            $pid = (int)($it['id'] ?? 0); $qty = (int)($it['qty'] ?? 0);
            if ($pid > 0 && $qty > 0) $items[$pid] = ($items[$pid] ?? 0) + $qty;
        }
        if (!$items) throw new ApiError('Your cart is empty.');
        if (count($items) > 200) throw new ApiError('Too many items in one order.');

        $pdo = db();
        $pdo->beginTransaction();
        try {
            $ids = array_keys($items);
            $s = $pdo->prepare(PRODUCT_SELECT . ' WHERE p.id IN (' . implode(',', array_fill(0, count($ids), '?')) . ') FOR UPDATE');
            $s->execute($ids);
            $products = [];
            foreach ($s->fetchAll() as $p) $products[(int)$p['id']] = $p;

            $subtotal = 0.0; $singles = 0.0;
            foreach ($items as $pid => $qty) {
                $p = $products[$pid] ?? null;
                if (!$p || !$p['is_active']) throw new ApiError('One of the cards in your cart is no longer available. Please refresh and try again.', 409);
                if ((int)$p['stock'] < $qty) {
                    throw new ApiError("Only {$p['stock']} left of {$p['name']} (" . product_meta($p) . '). Please update your cart.', 409);
                }
                $line = (float)$p['price'] * $qty;
                $subtotal += $line;
                if ($p['card_type'] !== 'Sealed Product') $singles += $line;
            }
            $shipping = $singles >= FREE_SHIP_THRESHOLD ? 0 : SHIP_FEE;
            $total = $subtotal + $shipping;
            $orderNo = new_order_no($pdo);

            $pdo->prepare('INSERT INTO orders (order_no, user_id, name, email, phone, address, city, province, zip, delivery, payment, notes, subtotal, shipping, total)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$orderNo, current_user()['id'] ?? null, $name, $email, $phone, $address, $city, $province, $zip, $delivery, $payment, $notes, $subtotal, $shipping, $total]);
            $orderId = (int)$pdo->lastInsertId();

            $insItem = $pdo->prepare('INSERT INTO order_items (order_id, product_id, name, meta, image, price, qty) VALUES (?, ?, ?, ?, ?, ?, ?)');
            $decStock = $pdo->prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
            foreach ($items as $pid => $qty) {
                $p = $products[$pid];
                $insItem->execute([$orderId, $pid, $p['name'], product_meta($p), $p['image'], $p['price'], $qty]);
                $decStock->execute([$qty, $pid]);
            }
            $pdo->prepare("INSERT INTO order_events (order_id, status, note) VALUES (?, 'pending', 'Order placed')")->execute([$orderId]);
            if (preg_match('/^[a-f0-9]{32}$/', $visitor)) {
                $pdo->prepare("DELETE FROM visitor_items WHERE visitor_id = ? AND kind = 'cart'")->execute([$visitor]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        $o = $pdo->prepare('SELECT * FROM orders WHERE id = ?');
        $o->execute([$orderId]);
        json_out(['order' => order_out($o->fetch())]);

    case 'track':
        // Tracking needs a signed-in account. A customer sees orders placed while signed in, plus guest
        // orders placed with their email once that email is verified (6-digit code at sign-up).
        $u = current_user();
        if (!$u) throw new ApiError('Please sign in to track your order.', 401);
        $no = strtoupper(trim((string)($_GET['order_no'] ?? '')));
        $s = db()->prepare('SELECT * FROM orders WHERE order_no = ?');
        $s->execute([$no]);
        $o = $s->fetch();
        if (!$o || !($u['role'] === 'admin' || owns_order($u, $o))) {
            throw new ApiError("We couldn't find order \"$no\" in your account. Sign in with the email you used for the order.", 404);
        }
        json_out(['order' => order_out($o)]);

    case 'mine':
        $u = current_user();
        if (!$u) throw new ApiError('Please sign in to track your order.', 401);
        if ($u['email_verified_at']) {
            $s = db()->prepare('SELECT * FROM orders WHERE user_id = ? OR (user_id IS NULL AND email = ?) ORDER BY id DESC LIMIT 50');
            $s->execute([$u['id'], strtolower($u['email'])]);
        } else {
            $s = db()->prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 50');
            $s->execute([$u['id']]);
        }
        json_out(['orders' => array_map('order_out', $s->fetchAll())]);

    default:
        throw new ApiError('Unknown action', 404);
}
