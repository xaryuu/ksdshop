<?php
// Admin-only endpoints: dashboard stats, products (with photos), sets, orders, customer demand.
require __DIR__ . '/bootstrap.php';
require_admin();

$pdo = db();

function save_upload(array $f): string
{
    if (($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
        throw new ApiError($f['error'] === UPLOAD_ERR_INI_SIZE || $f['error'] === UPLOAD_ERR_FORM_SIZE ? 'Image is too large.' : 'Image upload failed.');
    }
    if ($f['size'] > UPLOAD_MAX_BYTES) throw new ApiError('Image must be 5 MB or smaller.');
    $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']);
    $ext = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'image/gif' => 'gif'][$mime] ?? null;
    if (!$ext || !@getimagesize($f['tmp_name'])) throw new ApiError('Please upload a JPG, PNG, WEBP or GIF image.');
    if (!is_dir(UPLOAD_DIR) && !mkdir(UPLOAD_DIR, 0755, true)) throw new ApiError('Upload folder is not writable.', 500);
    $name = bin2hex(random_bytes(12)) . '.' . $ext;
    if (!move_uploaded_file($f['tmp_name'], UPLOAD_DIR . '/' . $name)) throw new ApiError('Could not save the image.', 500);
    return UPLOAD_URL . $name;
}

function delete_image(?string $path): void
{
    if (!$path || !str_starts_with($path, UPLOAD_URL)) return;
    // Keep the file if an order still references it (order history shows the photo).
    $s = db()->prepare('SELECT 1 FROM order_items WHERE image = ? LIMIT 1');
    $s->execute([$path]);
    if ($s->fetchColumn()) return;
    $file = UPLOAD_DIR . '/' . basename($path);
    if (is_file($file)) @unlink($file);
}

function product_fields(array $in): array
{
    $type = one_of(str_in($in, 'cardType', 40), CARD_TYPES, 'card type');
    $sealed = $type === 'Sealed Product';
    $set = str_in($in, 'set', 20, true, 'Set');
    $s = db()->prepare('SELECT 1 FROM sets WHERE id = ?');
    $s->execute([$set]);
    if (!$s->fetchColumn()) throw new ApiError('Please choose a valid set.');
    $price = (float)($in['price'] ?? -1);
    if ($price < 0 || $price > 10000000) throw new ApiError('Please enter a valid price.');
    $stock = (int)($in['stock'] ?? -1);
    if ($stock < 0 || $stock > 100000) throw new ApiError('Please enter a valid stock quantity.');
    return [
        'name' => str_in($in, 'name', 160, true, 'Card name'),
        'set_id' => $set,
        'number' => str_in($in, 'number', 20, !$sealed, 'Collector number'),
        'rarity' => $sealed ? 'Sealed Product' : one_of(str_in($in, 'rarity', 40), RARITIES, 'rarity'),
        'card_type' => $type,
        'energy_type' => $sealed ? 'Sealed' : one_of(str_in($in, 'energy', 20) ?: 'Colorless', ENERGY_TYPES, 'energy type'),
        'card_condition' => $sealed ? null : one_of(str_in($in, 'condition', 4), CONDITIONS, 'condition'),
        'printing' => $sealed ? null : one_of(str_in($in, 'printing', 30), PRINTINGS, 'printing'),
        'price' => round($price, 2),
        'stock' => $stock,
        'description' => str_in($in, 'description', 2000),
        'illustrator' => $sealed ? '' : str_in($in, 'illustrator', 120),
        'is_active' => !empty($in['active']) && $in['active'] !== '0' && $in['active'] !== 'false' ? 1 : 0,
    ];
}

function demand_map(): array
{
    $rows = db()->query("SELECT vi.product_id,
            SUM(CASE WHEN vi.kind = 'cart' THEN vi.qty ELSE 0 END) AS cart_qty,
            SUM(vi.kind = 'cart') AS carts,
            SUM(vi.kind = 'wish') AS wishes
        FROM visitor_items vi JOIN visitors v ON v.id = vi.visitor_id
        WHERE v.updated_at >= NOW() - INTERVAL 30 DAY
        GROUP BY vi.product_id")->fetchAll();
    $m = [];
    foreach ($rows as $r) $m[(int)$r['product_id']] = ['cartQty' => (int)$r['cart_qty'], 'carts' => (int)$r['carts'], 'wishes' => (int)$r['wishes']];
    return $m;
}

switch (action()) {
    // ---------------- dashboard ----------------
    case 'stats':
        $q = fn(string $sql) => $pdo->query($sql)->fetchColumn();
        $recent = $pdo->query("SELECT o.*, (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS item_count FROM orders o ORDER BY o.id DESC LIMIT 6")->fetchAll();
        $wanted = $pdo->query("SELECT p.*, s.name AS set_name, s.code AS set_code, s.total AS set_total, s.release_date,
                d.cart_qty, d.carts, d.wishes
            FROM products p LEFT JOIN sets s ON s.id = p.set_id JOIN (
                SELECT vi.product_id, SUM(CASE WHEN vi.kind='cart' THEN vi.qty ELSE 0 END) AS cart_qty, SUM(vi.kind='cart') AS carts, SUM(vi.kind='wish') AS wishes
                FROM visitor_items vi JOIN visitors v ON v.id = vi.visitor_id
                WHERE v.updated_at >= NOW() - INTERVAL 30 DAY GROUP BY vi.product_id
            ) d ON d.product_id = p.id ORDER BY d.cart_qty + d.wishes DESC, d.carts DESC LIMIT 8")->fetchAll();
        json_out([
            'revenue' => (float)$q("SELECT COALESCE(SUM(total),0) FROM orders WHERE status IN ('paid','packed','shipped','delivered')"),
            'revenueMonth' => (float)$q("SELECT COALESCE(SUM(total),0) FROM orders WHERE status IN ('paid','packed','shipped','delivered') AND created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')"),
            'ordersToday' => (int)$q('SELECT COUNT(*) FROM orders WHERE DATE(created_at) = CURDATE()'),
            'toProcess' => (int)$q("SELECT COUNT(*) FROM orders WHERE status IN ('pending','paid','packed')"),
            'pending' => (int)$q("SELECT COUNT(*) FROM orders WHERE status = 'pending'"),
            'latestOrderId' => (int)$q('SELECT COALESCE(MAX(id),0) FROM orders'),
            'activeCarts' => (int)$q("SELECT COUNT(DISTINCT vi.visitor_id) FROM visitor_items vi JOIN visitors v ON v.id = vi.visitor_id WHERE vi.kind='cart' AND v.updated_at >= NOW() - INTERVAL 7 DAY"),
            'cartValue' => (float)$q("SELECT COALESCE(SUM(vi.qty * p.price),0) FROM visitor_items vi JOIN visitors v ON v.id = vi.visitor_id JOIN products p ON p.id = vi.product_id WHERE vi.kind='cart' AND v.updated_at >= NOW() - INTERVAL 7 DAY"),
            'products' => (int)$q('SELECT COUNT(*) FROM products'),
            'lowStock' => (int)$q('SELECT COUNT(*) FROM products WHERE is_active = 1 AND stock <= 2'),
            'customers' => (int)$q("SELECT COUNT(*) FROM users WHERE role = 'customer'"),
            'sets' => (int)$q('SELECT COUNT(*) FROM sets'),
            'openRequests' => (int)$q("SELECT COUNT(*) FROM card_requests WHERE status = 'open'"),
            'preordersToReview' => (int)$q("SELECT COUNT(*) FROM preorders WHERE status IN ('pending','payment_submitted')"),
            'latestPreorderId' => (int)$q('SELECT COALESCE(MAX(id),0) FROM preorders'),
            'recentOrders' => array_map(fn($o) => order_out($o, false), $recent),
            'mostWanted' => array_map(fn($r) => product_out($r) + ['cartQty' => (int)$r['cart_qty'], 'carts' => (int)$r['carts'], 'wishes' => (int)$r['wishes']], $wanted),
        ]);

    // ---------------- products ----------------
    case 'products':
        $rows = $pdo->query(PRODUCT_SELECT . ' ORDER BY p.updated_at DESC, p.id DESC')->fetchAll();
        $demand = demand_map();
        json_out(['products' => array_map(fn($r) => product_out($r) + ($demand[(int)$r['id']] ?? ['cartQty' => 0, 'carts' => 0, 'wishes' => 0]), $rows)]);

    case 'product_save':
        require_post();
        $in = input();
        $f = product_fields($in);
        $id = (int)($in['id'] ?? 0);
        $old = null;
        if ($id) {
            $s = $pdo->prepare('SELECT * FROM products WHERE id = ?');
            $s->execute([$id]);
            $old = $s->fetch();
            if (!$old) throw new ApiError('Product not found.', 404);
        }
        $image = $old['image'] ?? null;
        if (!empty($_FILES['image']) && ($_FILES['image']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
            $new = save_upload($_FILES['image']);
            if ($image) delete_image($image);
            $image = $new;
        } elseif (($url = tcgdex_image((string)($in['imageUrl'] ?? ''))) !== null) {
            // Official card picture picked from TCGdex (served from their CDN).
            if ($image !== $url) delete_image($image);
            $image = $url;
        } elseif (!empty($in['removeImage'])) {
            delete_image($image);
            $image = null;
        } elseif (!$id && !empty($in['copyImage']) && str_starts_with((string)$in['copyImage'], UPLOAD_URL)
            && is_file(UPLOAD_DIR . '/' . basename((string)$in['copyImage']))) {
            // Duplicated listing: copy the photo so each product owns its file.
            $src = UPLOAD_DIR . '/' . basename((string)$in['copyImage']);
            $name = bin2hex(random_bytes(12)) . '.' . pathinfo($src, PATHINFO_EXTENSION);
            if (copy($src, UPLOAD_DIR . '/' . $name)) $image = UPLOAD_URL . $name;
        }
        $f['image'] = $image;
        $cols = array_keys($f);
        if ($id) {
            $pdo->prepare('UPDATE products SET ' . implode(', ', array_map(fn($c) => "$c = ?", $cols)) . ' WHERE id = ?')
                ->execute([...array_values($f), $id]);
        } else {
            $pdo->prepare('INSERT INTO products (' . implode(', ', $cols) . ') VALUES (' . implode(', ', array_fill(0, count($cols), '?')) . ')')
                ->execute(array_values($f));
            $id = (int)$pdo->lastInsertId();
        }
        $s = $pdo->prepare(PRODUCT_SELECT . ' WHERE p.id = ?');
        $s->execute([$id]);
        json_out(['product' => product_out($s->fetch())]);

    case 'product_quick':
        // Inline edits from the products table: price, stock, visibility.
        require_post();
        $in = input();
        $id = (int)($in['id'] ?? 0);
        $sets = []; $vals = [];
        if (isset($in['price'])) { $p = (float)$in['price']; if ($p < 0) throw new ApiError('Invalid price.'); $sets[] = 'price = ?'; $vals[] = round($p, 2); }
        if (isset($in['stock'])) { $n = (int)$in['stock']; if ($n < 0) throw new ApiError('Invalid stock.'); $sets[] = 'stock = ?'; $vals[] = $n; }
        if (isset($in['active'])) { $sets[] = 'is_active = ?'; $vals[] = $in['active'] ? 1 : 0; }
        if (!$sets) throw new ApiError('Nothing to update.');
        $vals[] = $id;
        $pdo->prepare('UPDATE products SET ' . implode(', ', $sets) . ' WHERE id = ?')->execute($vals);
        json_out(['ok' => true]);

    case 'product_images':
        // Bulk-fill TCGdex pictures and illustrators, only where the product doesn't have one yet.
        require_post();
        $setImg = $pdo->prepare("UPDATE products SET image = ? WHERE id = ? AND (image IS NULL OR image = '')");
        $setIll = $pdo->prepare("UPDATE products SET illustrator = ? WHERE id = ? AND illustrator = ''");
        $images = 0; $artists = 0;
        foreach (array_slice((array)(input()['items'] ?? []), 0, 3000) as $it) {
            $id = (int)($it['id'] ?? 0);
            $url = tcgdex_image((string)($it['imageUrl'] ?? ''));
            if ($url !== null) { $setImg->execute([$url, $id]); $images += $setImg->rowCount(); }
            $ill = mb_substr(trim((string)($it['illustrator'] ?? '')), 0, 120);
            if ($ill !== '') { $setIll->execute([$ill, $id]); $artists += $setIll->rowCount(); }
        }
        json_out(['updated' => $images, 'illustrators' => $artists]);

    case 'product_delete':
        require_post();
        $id = (int)(input()['id'] ?? 0);
        $s = $pdo->prepare('SELECT image FROM products WHERE id = ?');
        $s->execute([$id]);
        $img = $s->fetchColumn();
        $pdo->prepare('DELETE FROM products WHERE id = ?')->execute([$id]);
        delete_image($img ?: null);
        json_out(['ok' => true]);

    // ---------------- sets ----------------
    case 'sets':
        $rows = $pdo->query('SELECT s.*, (SELECT COUNT(*) FROM products p WHERE p.set_id = s.id) AS product_count
            FROM sets s ORDER BY s.release_date IS NULL, s.release_date DESC, s.name')->fetchAll();
        json_out(['sets' => array_map(fn($r) => set_out($r) + ['products' => (int)$r['product_count']], $rows)]);

    case 'set_save':
        require_post();
        $in = input();
        $code = strtoupper(str_in($in, 'code', 12, true, 'Set code'));
        $id = strtolower(str_in($in, 'id', 20)) ?: strtolower(preg_replace('/[^a-z0-9]/i', '', $code));
        if (!preg_match('/^[a-z0-9-]{1,20}$/', $id)) throw new ApiError('Set id may only use letters, numbers and dashes.');
        $date = str_in($in, 'date', 10);
        if ($date !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) throw new ApiError('Invalid release date.');
        $pdo->prepare('INSERT INTO sets (id, name, code, release_date, total, series) VALUES (?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE name = VALUES(name), code = VALUES(code), release_date = VALUES(release_date), total = VALUES(total), series = VALUES(series)')
            ->execute([$id, str_in($in, 'name', 120, true, 'Set name'), $code, $date ?: null, max(0, (int)($in['total'] ?? 0)), str_in($in, 'series', 60) ?: 'Other']);
        json_out(['ok' => true, 'id' => $id]);

    case 'set_delete':
        require_post();
        $id = (string)(input()['id'] ?? '');
        $s = $pdo->prepare('SELECT COUNT(*) FROM products WHERE set_id = ?');
        $s->execute([$id]);
        if ($s->fetchColumn() > 0) throw new ApiError('Remove or move the products in this set first.');
        $pdo->prepare('DELETE FROM sets WHERE id = ?')->execute([$id]);
        json_out(['ok' => true]);

    case 'import':
        // Imports the default set list and (optionally) the sample catalog from assets/js/data.js.
        require_post();
        $in = input();
        $pdo->beginTransaction();
        $insSet = $pdo->prepare('INSERT IGNORE INTO sets (id, name, code, release_date, total, series) VALUES (?, ?, ?, ?, ?, ?)');
        $nSets = 0;
        foreach ((array)($in['sets'] ?? []) as $s) {
            if (!preg_match('/^[a-z0-9-]{1,20}$/', (string)($s['id'] ?? ''))) continue;
            $insSet->execute([$s['id'], mb_substr((string)$s['name'], 0, 120), mb_substr((string)$s['code'], 0, 12), $s['date'] ?: null, (int)($s['total'] ?? 0), mb_substr((string)($s['series'] ?? 'Other'), 0, 60)]);
            $nSets += $insSet->rowCount();
        }
        $nProducts = 0;
        foreach ((array)($in['products'] ?? []) as $p) {
            try {
                $f = product_fields($p + ['active' => 1]);
            } catch (ApiError) {
                continue;
            }
            $f['image'] = null;
            $cols = array_keys($f);
            $pdo->prepare('INSERT INTO products (' . implode(', ', $cols) . ') VALUES (' . implode(', ', array_fill(0, count($cols), '?')) . ')')
                ->execute(array_values($f));
            $nProducts++;
        }
        $pdo->commit();
        json_out(['sets' => $nSets, 'products' => $nProducts]);

    // ---------------- orders ----------------
    case 'orders':
        $where = []; $vals = [];
        $status = (string)($_GET['status'] ?? '');
        if ($status === 'open') $where[] = "o.status IN ('pending','paid','packed')";
        elseif (in_array($status, ORDER_STATUSES, true)) { $where[] = 'o.status = ?'; $vals[] = $status; }
        $q = trim((string)($_GET['q'] ?? ''));
        if ($q !== '') {
            $where[] = '(o.order_no LIKE ? OR o.name LIKE ? OR o.email LIKE ? OR o.phone LIKE ?)';
            array_push($vals, "%$q%", "%$q%", "%$q%", "%$q%");
        }
        $s = $pdo->prepare('SELECT o.*, (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS item_count FROM orders o'
            . ($where ? ' WHERE ' . implode(' AND ', $where) : '') . ' ORDER BY o.id DESC LIMIT 300');
        $s->execute($vals);
        $counts = $pdo->query('SELECT status, COUNT(*) n FROM orders GROUP BY status')->fetchAll(PDO::FETCH_KEY_PAIR);
        json_out(['orders' => array_map(fn($o) => order_out($o, false), $s->fetchAll()), 'counts' => array_map('intval', $counts)]);

    case 'order':
        $s = $pdo->prepare('SELECT * FROM orders WHERE id = ?');
        $s->execute([(int)($_GET['id'] ?? 0)]);
        $o = $s->fetch();
        if (!$o) throw new ApiError('Order not found.', 404);
        json_out(['order' => order_out($o)]);

    case 'order_status':
        require_post();
        $in = input();
        $id = (int)($in['id'] ?? 0);
        $status = one_of((string)($in['status'] ?? ''), ORDER_STATUSES, 'status');
        $note = str_in($in, 'note', 255);
        $tracking = str_in($in, 'lbcTracking', 40);
        $pdo->beginTransaction();
        $s = $pdo->prepare('SELECT * FROM orders WHERE id = ? FOR UPDATE');
        $s->execute([$id]);
        $o = $s->fetch();
        if (!$o) throw new ApiError('Order not found.', 404);
        if ($o['status'] === 'cancelled' && $status !== 'cancelled') throw new ApiError('Cancelled orders cannot be reopened. Ask the customer to order again.');
        if ($status === 'cancelled' && $o['status'] !== 'cancelled') {
            // Put the cards back in stock.
            $pdo->prepare('UPDATE products p JOIN order_items i ON i.product_id = p.id SET p.stock = p.stock + i.qty WHERE i.order_id = ?')->execute([$id]);
        }
        $pdo->prepare('UPDATE orders SET status = ?, lbc_tracking = ? WHERE id = ?')->execute([$status, $tracking, $id]);
        if ($status !== $o['status'] || $note !== '') {
            $pdo->prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)')->execute([$id, $status, $note]);
        }
        $pdo->commit();
        $s = $pdo->prepare('SELECT * FROM orders WHERE id = ?');
        $s->execute([$id]);
        json_out(['order' => order_out($s->fetch())]);

    // ---------------- customer demand ----------------
    case 'carts':
        $visitors = $pdo->query("SELECT v.id, v.updated_at, u.name, u.email, u.phone
            FROM visitors v LEFT JOIN users u ON u.id = v.user_id
            WHERE v.updated_at >= NOW() - INTERVAL 30 DAY AND EXISTS (SELECT 1 FROM visitor_items vi WHERE vi.visitor_id = v.id)
            ORDER BY v.updated_at DESC LIMIT 200")->fetchAll();
        $items = $pdo->query("SELECT p.*, s.name AS set_name, s.code AS set_code, s.total AS set_total, s.release_date,
                vi.visitor_id, vi.kind, vi.qty, vi.added_at
            FROM visitor_items vi JOIN visitors v ON v.id = vi.visitor_id
            JOIN products p ON p.id = vi.product_id LEFT JOIN sets s ON s.id = p.set_id
            WHERE v.updated_at >= NOW() - INTERVAL 30 DAY ORDER BY vi.added_at DESC")->fetchAll();
        $byVisitor = [];
        foreach ($items as $r) {
            $byVisitor[$r['visitor_id']][] = product_out($r) + ['kind' => $r['kind'], 'qty' => (int)$r['qty'], 'addedAt' => $r['added_at']];
        }
        $demand = demand_map();
        $wantedIds = array_keys($demand);
        $wanted = [];
        if ($wantedIds) {
            $s = $pdo->prepare(PRODUCT_SELECT . ' WHERE p.id IN (' . implode(',', array_fill(0, count($wantedIds), '?')) . ')');
            $s->execute($wantedIds);
            foreach ($s->fetchAll() as $r) $wanted[] = product_out($r) + $demand[(int)$r['id']];
            usort($wanted, fn($a, $b) => ($b['cartQty'] + $b['wishes']) <=> ($a['cartQty'] + $a['wishes']));
        }
        json_out([
            'visitors' => array_map(fn($v) => [
                'id' => substr($v['id'], 0, 8), 'updated' => $v['updated_at'],
                'customer' => $v['email'] ? ['name' => $v['name'], 'email' => $v['email'], 'phone' => $v['phone']] : null,
                'items' => $byVisitor[$v['id']] ?? [],
            ], $visitors),
            'wanted' => $wanted,
        ]);

    // ---------------- preorders ----------------
    case 'preorders':
        $rows = $pdo->query('SELECT * FROM preorders ORDER BY id DESC LIMIT 500')->fetchAll();
        $def = $pdo->query("SELECT v FROM meta WHERE k = 'po_instructions'")->fetchColumn();
        json_out(['preorders' => array_map('preorder_out', $rows), 'defaultInstructions' => $def !== false ? $def : '']);

    case 'preorder_invoice':
        // Approve: set a price for every card, shipping, due date and payment instructions, then email the invoice.
        require_post();
        require_once __DIR__ . '/mailer.php';
        $in = input();
        $id = (int)($in['id'] ?? 0);
        $shipRaw = trim((string)($in['shipping'] ?? '0'));
        if (!is_numeric($shipRaw) || (float)$shipRaw < 0 || (float)$shipRaw > 100000) throw new ApiError('Enter a valid shipping fee (0 for free).');
        $shipping = round((float)$shipRaw, 2);
        $due = trim((string)($in['dueDate'] ?? ''));
        if ($due !== '' && (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $due) || !strtotime($due))) throw new ApiError('Enter a valid due date.');
        $instructions = trim(mb_substr((string)($in['instructions'] ?? ''), 0, 2000));
        if ($instructions === '') throw new ApiError('Add payment instructions (e.g. GCash number and account name).');
        $note = str_in($in, 'note', 1000);
        $prices = is_array($in['prices'] ?? null) ? $in['prices'] : [];

        $pdo->beginTransaction();
        $s = $pdo->prepare('SELECT * FROM preorders WHERE id = ? FOR UPDATE');
        $s->execute([$id]);
        $o = $s->fetch();
        if (!$o) { $pdo->rollBack(); throw new ApiError('Preorder not found.', 404); }
        if (!in_array($o['status'], ['pending', 'invoiced'], true)) { $pdo->rollBack(); throw new ApiError('Only new or invoiced preorders can be priced.', 409); }
        $items = $pdo->prepare('SELECT id, qty FROM preorder_items WHERE preorder_id = ?');
        $items->execute([$id]);
        $subtotal = 0.0;
        $upd = $pdo->prepare('UPDATE preorder_items SET unit_price = ? WHERE id = ?');
        foreach ($items->fetchAll() as $it) {
            $raw = trim((string)($prices[$it['id']] ?? ''));
            if ($raw === '' || !is_numeric($raw) || (float)$raw <= 0 || (float)$raw > 10000000) { $pdo->rollBack(); throw new ApiError('Enter a price for every card.'); }
            $price = round((float)$raw, 2);
            $upd->execute([$price, $it['id']]);
            $subtotal += $price * (int)$it['qty'];
        }
        $pdo->prepare("UPDATE preorders SET status = 'invoiced', subtotal = ?, shipping = ?, total = ?, due_date = ?, instructions = ?, admin_note = ?, invoiced_at = NOW() WHERE id = ?")
            ->execute([$subtotal, $shipping, $subtotal + $shipping, $due ?: null, $instructions, $note, $id]);
        $pdo->prepare("REPLACE INTO meta (k, v) VALUES ('po_instructions', ?)")->execute([$instructions]); // remembered as the default for the next invoice
        $pdo->commit();
        $s = $pdo->prepare('SELECT * FROM preorders WHERE id = ?');
        $s->execute([$id]);
        $po = preorder_out($s->fetch());
        $emailed = false; $emailError = '';
        try { send_preorder_invoice($po); $emailed = true; } catch (Throwable $e) { $emailError = $e->getMessage(); }
        json_out(['preorder' => $po, 'emailed' => $emailed, 'emailError' => $emailError]);

    case 'preorder_status':
        // paid (payment confirmed), shipped (with the LBC tracking number), completed, declined, or invoiced again when a
        // payment couldn't be found. Saving "shipped" again just corrects the tracking number.
        require_post();
        require_once __DIR__ . '/mailer.php';
        $in = input();
        $id = (int)($in['id'] ?? 0);
        $to = one_of((string)($in['status'] ?? ''), ['paid', 'shipped', 'completed', 'declined', 'invoiced'], 'status');
        $tracking = str_in($in, 'lbcTracking', 40);
        if ($to === 'shipped' && $tracking === '') throw new ApiError('Enter the LBC tracking number so the customer can track the parcel.');
        $note = str_in($in, 'note', 1000);
        $allowed = ['paid' => ['invoiced', 'payment_submitted'], 'shipped' => ['paid', 'shipped'], 'completed' => ['paid', 'shipped'],
            'declined' => ['pending', 'invoiced', 'payment_submitted'], 'invoiced' => ['payment_submitted']];
        $pdo->beginTransaction();
        $s = $pdo->prepare('SELECT * FROM preorders WHERE id = ? FOR UPDATE');
        $s->execute([$id]);
        $o = $s->fetch();
        if (!$o) { $pdo->rollBack(); throw new ApiError('Preorder not found.', 404); }
        if (!in_array($o['status'], $allowed[$to], true)) { $pdo->rollBack(); throw new ApiError('That change isn’t possible for this preorder now.', 409); }
        if ($to === 'declined' && $note === '') { $pdo->rollBack(); throw new ApiError('Tell the customer why the preorder is declined.'); }
        $sql = "UPDATE preorders SET status = ?, admin_note = IF(? = '', admin_note, ?)" . ($to === 'paid' ? ', paid_at = NOW()' : '')
            . ($to === 'shipped' ? ', lbc_tracking = ?, shipped_at = COALESCE(shipped_at, NOW())' : '') . ' WHERE id = ?';
        $pdo->prepare($sql)->execute($to === 'shipped' ? [$to, $note, $note, $tracking, $id] : [$to, $note, $note, $id]);
        $pdo->commit();
        $s = $pdo->prepare('SELECT * FROM preorders WHERE id = ?');
        $s->execute([$id]);
        $po = preorder_out($s->fetch());
        $emailed = false;
        // Shipping isn't emailed: the tracking number shows in the customer's account, with a notification.
        if ($to !== 'shipped') {
            try { send_preorder_update($po, $to === 'invoiced' ? 'payment_issue' : $to); $emailed = true; } catch (Throwable $e) { /* status is saved either way */ }
        }
        json_out(['preorder' => $po, 'emailed' => $emailed]);

    // ---------------- card requests ("Looking for this card") ----------------
    case 'requests':
        $rows = $pdo->query("SELECT r.*, r.image AS request_image, p.image, p.stock, p.price, p.card_condition, p.printing, p.is_active, s.code AS set_code,
                po.id AS po_id, po.preorder_no, po.status AS po_status, po.total AS po_total
            FROM card_requests r LEFT JOIN products p ON p.id = r.product_id LEFT JOIN sets s ON s.id = p.set_id
            LEFT JOIN preorders po ON po.id = (SELECT MAX(x.id) FROM preorders x WHERE x.request_id = r.id)
            ORDER BY r.status = 'open' DESC, r.created_at DESC LIMIT 1000")->fetchAll();
        json_out(['requests' => array_map(fn($r) => [
            'id' => (int)$r['id'],
            'productId' => $r['product_id'] !== null ? (int)$r['product_id'] : null,
            'cardName' => $r['card_name'], 'setName' => $r['set_name'], 'number' => $r['card_number'], 'setCode' => $r['set_code'] ?? '',
            'condition' => $r['condition_pref'], 'qty' => (int)$r['qty'], 'maxPrice' => $r['max_price'] !== null ? (float)$r['max_price'] : null,
            'requestImage' => $r['request_image'], 'tcgId' => $r['tcgdex_id'],
            'name' => $r['name'], 'contact' => $r['contact'], 'note' => $r['note'], 'status' => $r['status'],
            'created' => $r['created_at'], 'updated' => $r['updated_at'],
            'listing' => $r['product_id'] !== null && $r['price'] !== null ? [
                'image' => $r['image'], 'stock' => (int)$r['stock'], 'price' => (float)$r['price'],
                'condition' => $r['card_condition'], 'printing' => $r['printing'], 'active' => (bool)$r['is_active'],
            ] : null,
            'invoice' => $r['po_id'] !== null ? ['id' => (int)$r['po_id'], 'no' => $r['preorder_no'], 'status' => $r['po_status'], 'total' => (float)$r['po_total']] : null,
        ], $rows), 'defaultInstructions' => (string)($pdo->query("SELECT v FROM meta WHERE k = 'po_instructions'")->fetchColumn() ?: '')]);

    case 'request_invoice':
        // "Mark found" + invoice: the card is available. Creates an invoiced preorder for the shopper (they pay it under
        // My preorders, with the payment reference and delivery address) and marks the request found.
        require_post();
        $in = input();
        $id = (int)($in['id'] ?? 0);
        $qty = (int)($in['qty'] ?? 0);
        if ($qty < 1 || $qty > 20) throw new ApiError('Quantity must be between 1 and 20.');
        $priceRaw = trim((string)($in['price'] ?? ''));
        if (!is_numeric($priceRaw) || (float)$priceRaw <= 0 || (float)$priceRaw > 10000000) throw new ApiError('Enter the price for the card.');
        $price = round((float)$priceRaw, 2);
        $shipRaw = trim((string)($in['shipping'] ?? '0'));
        if (!is_numeric($shipRaw) || (float)$shipRaw < 0 || (float)$shipRaw > 100000) throw new ApiError('Enter a valid shipping fee (0 for free).');
        $shipping = round((float)$shipRaw, 2);
        $due = trim((string)($in['dueDate'] ?? ''));
        if ($due !== '' && (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $due) || !strtotime($due))) throw new ApiError('Enter a valid due date.');
        $instructions = trim(mb_substr((string)($in['instructions'] ?? ''), 0, 2000));
        if ($instructions === '') throw new ApiError('Add payment instructions (e.g. GCash number and account name).');
        $note = str_in($in, 'note', 1000);

        $pdo->beginTransaction();
        $s = $pdo->prepare('SELECT r.*, p.image AS product_image FROM card_requests r LEFT JOIN products p ON p.id = r.product_id WHERE r.id = ? FOR UPDATE');
        $s->execute([$id]);
        $r = $s->fetch();
        if (!$r) { $pdo->rollBack(); throw new ApiError('Request not found.', 404); }
        $open = $pdo->prepare("SELECT preorder_no FROM preorders WHERE request_id = ? AND status IN ('invoiced','payment_submitted','paid') LIMIT 1");
        $open->execute([$id]);
        if ($no = $open->fetchColumn()) { $pdo->rollBack(); throw new ApiError("This request already has invoice $no. Open it under Preorders.", 409); }

        // Whose account the invoice goes to: the request's email, or the account that sent it.
        $acct = null;
        if ($r['user_id'] !== null) {
            $q = $pdo->prepare('SELECT id, email, phone FROM users WHERE id = ?');
            $q->execute([$r['user_id']]);
            $acct = $q->fetch() ?: null;
        }
        $email = str_contains($r['contact'], '@') ? strtolower($r['contact']) : strtolower((string)($acct['email'] ?? ''));
        if ($email === '') { $pdo->rollBack(); throw new ApiError('This shopper only left a mobile number and has no shop account, so the invoice has nowhere to show. Text them instead, then use Mark found only.'); }
        if (!$acct || strtolower($acct['email']) !== $email) {
            $q = $pdo->prepare('SELECT id, email, phone FROM users WHERE email = ?');
            $q->execute([$email]);
            $acct = $q->fetch() ?: null;
        }
        $phone = !str_contains($r['contact'], '@') ? $r['contact'] : (string)($acct['phone'] ?? '');

        $no = new_preorder_no($pdo);
        $pdo->prepare("INSERT INTO preorders (preorder_no, user_id, request_id, name, email, phone, note, status, subtotal, shipping, total, due_date, instructions, admin_note, invoiced_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'invoiced', ?, ?, ?, ?, ?, ?, NOW())")
            ->execute([$no, $acct['id'] ?? null, $id, $r['name'], $email, $phone, $r['note'], $price * $qty, $shipping, $price * $qty + $shipping,
                $due ?: null, $instructions, $note]);
        $poId = (int)$pdo->lastInsertId();
        $image = $r['image'] !== '' ? $r['image'] : (string)($r['product_image'] ?? '');
        $pdo->prepare('INSERT INTO preorder_items (preorder_id, card_name, set_name, card_number, image, tcgdex_id, condition_pref, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$poId, $r['card_name'], $r['set_name'], $r['card_number'], $image, $r['tcgdex_id'], $r['condition_pref'], $qty, $price]);
        $pdo->prepare("UPDATE card_requests SET status = 'found' WHERE id = ?")->execute([$id]);
        $pdo->prepare("REPLACE INTO meta (k, v) VALUES ('po_instructions', ?)")->execute([$instructions]);
        $pdo->commit();

        // No email: the invoice shows in the shopper's account under My preorders, where they pay and enter their address.
        $s = $pdo->prepare('SELECT * FROM preorders WHERE id = ?');
        $s->execute([$poId]);
        json_out(['preorder' => preorder_out($s->fetch()), 'hasAccount' => $acct !== null]);

    case 'request_status':
        require_post();
        $in = input();
        $id = (int)($in['id'] ?? 0);
        $status = one_of((string)($in['status'] ?? ''), ['open', 'found', 'closed'], 'status');
        $s = $pdo->prepare('UPDATE card_requests SET status = ? WHERE id = ?');
        $s->execute([$status, $id]);
        if (!$s->rowCount() && !$pdo->query('SELECT 1 FROM card_requests WHERE id = ' . $id)->fetchColumn()) throw new ApiError('Request not found.', 404);
        json_out(['ok' => true]);

    case 'request_delete':
        require_post();
        $pdo->prepare('DELETE FROM card_requests WHERE id = ?')->execute([(int)(input()['id'] ?? 0)]);
        json_out(['ok' => true]);

    case 'customers':
        $rows = $pdo->query("SELECT u.id, u.name, u.email, u.phone, u.created_at,
                COUNT(o.id) AS orders, COALESCE(SUM(CASE WHEN o.status <> 'cancelled' THEN o.total END), 0) AS spent, MAX(o.created_at) AS last_order
            FROM users u LEFT JOIN orders o ON o.user_id = u.id OR (o.user_id IS NULL AND o.email = u.email)
            WHERE u.role = 'customer' GROUP BY u.id ORDER BY u.created_at DESC LIMIT 500")->fetchAll();
        json_out(['customers' => array_map(fn($r) => ['id' => (int)$r['id'], 'name' => $r['name'], 'email' => $r['email'], 'phone' => $r['phone'],
            'joined' => $r['created_at'], 'orders' => (int)$r['orders'], 'spent' => (float)$r['spent'], 'lastOrder' => $r['last_order']], $rows)]);

    default:
        throw new ApiError('Unknown action', 404);
}
