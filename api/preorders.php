<?php
// Customer preorders: paste TCGplayer / eBay links, wait for the shop to approve and send an invoice, then pay and
// give a delivery address. The shop buys the cards after payment; delivery takes about 2–3 weeks.
// Status flow: pending → invoiced → payment_submitted → paid → completed  (or declined / cancelled)
require __DIR__ . '/bootstrap.php';
require __DIR__ . '/mailer.php';

const PO_MAX_LINES = 30;
const PO_MAX_QTY = 20;
const PO_PER_HOUR = 5;

function po_user(): array
{
    $u = current_user();
    if (!$u) throw new ApiError('Please sign in to preorder.', 401);
    return $u;
}

/** The signed-in customer's own preorder, locked for update. */
function po_own(PDO $pdo, array $u, int $id): array
{
    $s = $pdo->prepare('SELECT * FROM preorders WHERE id = ? AND user_id = ? FOR UPDATE');
    $s->execute([$id, $u['id']]);
    $o = $s->fetch();
    if (!$o) throw new ApiError('Preorder not found.', 404);
    return $o;
}

function po_fetch(PDO $pdo, int $id): array
{
    $s = $pdo->prepare('SELECT * FROM preorders WHERE id = ?');
    $s->execute([$id]);
    return preorder_out($s->fetch());
}

$pdo = db();
switch (action()) {
    case 'mine':
        $u = po_user();
        // Invoices for card requests sent before the shopper had an account: they become theirs once they sign in
        // with the same (verified) email.
        $pdo->prepare('UPDATE preorders SET user_id = ? WHERE user_id IS NULL AND email = ?')->execute([$u['id'], strtolower($u['email'])]);
        $s = $pdo->prepare('SELECT * FROM preorders WHERE user_id = ? ORDER BY id DESC LIMIT 100');
        $s->execute([$u['id']]);
        json_out(['preorders' => array_map('preorder_out', $s->fetchAll())]);

    case 'create':
        require_post();
        $u = po_user();
        $in = input();
        $recent = $pdo->prepare('SELECT COUNT(*) FROM preorders WHERE user_id = ? AND created_at > NOW() - INTERVAL 1 HOUR');
        $recent->execute([$u['id']]);
        if ((int)$recent->fetchColumn() >= PO_PER_HOUR) throw new ApiError('You’ve sent several preorders in the last hour. Please wait a bit, or add cards to one preorder.', 429);

        $lines = [];
        foreach (array_slice((array)($in['items'] ?? []), 0, PO_MAX_LINES + 1) as $it) {
            if (!is_array($it)) continue;
            $raw = trim((string)($it['link'] ?? ''));
            $name = str_in($it, 'cardName', 160);
            if ($raw === '' && $name === '') continue;
            $link = listing_link($raw);
            if ($name === '') throw new ApiError('Write the card name for every link.');
            $qty = (int)($it['qty'] ?? 1);
            if ($qty < 1 || $qty > PO_MAX_QTY) throw new ApiError('Quantity must be between 1 and ' . PO_MAX_QTY . ' for each card.');
            $lines[] = [$name, $link, $qty];
        }
        if (!$lines) throw new ApiError('Add at least one card to your preorder.');
        if (count($lines) > PO_MAX_LINES) throw new ApiError('A preorder can have up to ' . PO_MAX_LINES . ' different cards.');

        $phone = preg_replace('/[\s-]/', '', str_in($in, 'phone', 20)) ?: (string)$u['phone'];
        if ($phone !== '' && !preg_match('/^(09|\+639)\d{9}$/', $phone)) throw new ApiError('Please enter a valid PH mobile number (e.g. 0917 123 4567).');
        $note = str_in($in, 'note', 1000);

        $pdo->beginTransaction();
        $no = new_preorder_no($pdo);
        $pdo->prepare('INSERT INTO preorders (preorder_no, user_id, name, email, phone, note) VALUES (?, ?, ?, ?, ?, ?)')
            ->execute([$no, $u['id'], $u['name'], strtolower($u['email']), $phone, $note]);
        $id = (int)$pdo->lastInsertId();
        $ins = $pdo->prepare("INSERT INTO preorder_items (preorder_id, card_name, link, condition_pref, qty) VALUES (?, ?, ?, '', ?)");
        foreach ($lines as $l) $ins->execute(array_merge([$id], $l));
        $pdo->commit();
        $po = po_fetch($pdo, $id);
        notify_shop_preorder($po, 'new');
        json_out(['preorder' => $po]);

    case 'cancel':
        require_post();
        $u = po_user();
        $pdo->beginTransaction();
        $o = po_own($pdo, $u, (int)(input()['id'] ?? 0));
        if (!in_array($o['status'], ['pending', 'invoiced'], true)) { $pdo->rollBack(); throw new ApiError('This preorder can no longer be cancelled. Please message the shop.', 409); }
        $pdo->prepare("UPDATE preorders SET status = 'cancelled' WHERE id = ?")->execute([$o['id']]);
        $pdo->commit();
        json_out(['preorder' => po_fetch($pdo, (int)$o['id'])]);

    case 'pay':
        // The customer paid outside the site (GCash, Maya, bank) and tells us the reference number and where to deliver.
        require_post();
        $u = po_user();
        $in = input();
        $method = one_of(str_in($in, 'method', 40), PO_PAYMENT_METHODS, 'payment method');
        $ref = str_in($in, 'reference', 100);
        if (mb_strlen($ref) < 4) throw new ApiError('Enter the payment reference number from your receipt.');
        $address = str_in($in, 'address', 500);
        if (mb_strlen($address) < 10) throw new ApiError('Enter your full delivery address (house no., street, barangay, city, province).');
        $phone = preg_replace('/[\s-]/', '', str_in($in, 'phone', 20));
        if (!preg_match('/^(09|\+639)\d{9}$/', $phone)) throw new ApiError('Enter a valid PH mobile number for the courier (e.g. 0917 123 4567).');
        $pdo->beginTransaction();
        $o = po_own($pdo, $u, (int)($in['id'] ?? 0));
        if ($o['status'] !== 'invoiced') { $pdo->rollBack(); throw new ApiError('This preorder isn’t waiting for payment.', 409); }
        $pdo->prepare("UPDATE preorders SET status = 'payment_submitted', payment_method = ?, payment_ref = ?, address = ?, phone = ? WHERE id = ?")
            ->execute([$method, $ref, $address, $phone, $o['id']]);
        $pdo->commit();
        $po = po_fetch($pdo, (int)$o['id']);
        notify_shop_preorder($po, 'payment');
        json_out(['preorder' => $po]);

    default:
        throw new ApiError('Unknown action', 404);
}
