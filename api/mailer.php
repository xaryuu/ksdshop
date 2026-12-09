<?php
// Minimal SMTP sender for Gmail (SSL on port 465, AUTH LOGIN). No external libraries needed.
declare(strict_types=1);

function mail_configured(): bool
{
    return SMTP_USER !== '' && SMTP_PASS !== '';
}

function send_mail(string $to, string $subject, string $text, string $html): void
{
    if (!filter_var($to, FILTER_VALIDATE_EMAIL) || preg_match('/[\r\n]/', $to)) throw new ApiError('Invalid email address.');

    if (!mail_configured()) {
        if (MAIL_DEV_LOG) {
            file_put_contents(__DIR__ . '/mail.log', '[' . date('c') . "] To: $to\nSubject: $subject\n$text\n\n", FILE_APPEND | LOCK_EX);
            return;
        }
        error_log('[ksdshop] Email not sent: set SMTP_USER and SMTP_PASS in api/config.php');
        throw new ApiError('Email sending is not set up yet. Please try again later.', 503);
    }

    $fp = @stream_socket_client('ssl://' . SMTP_HOST . ':' . SMTP_PORT, $errno, $errstr, 15, STREAM_CLIENT_CONNECT,
        stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]));
    if (!$fp) {
        error_log("[ksdshop] SMTP connect failed: $errstr ($errno)");
        throw new ApiError('Could not send the email right now. Please try again.', 502);
    }
    stream_set_timeout($fp, 15);

    $read = function () use ($fp): array {
        $data = '';
        while (($line = fgets($fp, 1024)) !== false) {
            $data .= $line;
            if (strlen($line) < 4 || $line[3] === ' ') break;
        }
        return [(int)substr($data, 0, 3), $data];
    };
    $cmd = function (?string $line, int $expect) use ($fp, $read): void {
        if ($line !== null) fwrite($fp, $line . "\r\n");
        [$code, $data] = $read();
        if ($code !== $expect) {
            error_log('[ksdshop] SMTP error after "' . (str_starts_with((string)$line, 'AUTH') || $expect === 235 ? '[auth]' : $line) . '": ' . trim($data));
            throw new ApiError($code === 535 ? 'Email login failed. Check the Gmail App Password in api/config.php.' : 'Could not send the email right now. Please try again.', 502);
        }
    };

    try {
        $cmd(null, 220);
        $cmd('EHLO ksdshop.local', 250);
        $cmd('AUTH LOGIN', 334);
        $cmd(base64_encode(SMTP_USER), 334);
        $cmd(base64_encode(str_replace(' ', '', SMTP_PASS)), 235);
        $cmd('MAIL FROM:<' . SMTP_USER . '>', 250);
        $cmd('RCPT TO:<' . $to . '>', 250);
        $cmd('DATA', 354);

        $boundary = 'b' . bin2hex(random_bytes(12));
        $enc = fn(string $s) => '=?UTF-8?B?' . base64_encode($s) . '?=';
        $headers = [
            'Date: ' . date('r'),
            'From: ' . $enc(MAIL_FROM_NAME) . ' <' . SMTP_USER . '>',
            'To: <' . $to . '>',
            'Subject: ' . $enc($subject),
            'Message-ID: <' . bin2hex(random_bytes(16)) . '@' . substr(strrchr(SMTP_USER, '@'), 1) . '>',
            'MIME-Version: 1.0',
            'Content-Type: multipart/alternative; boundary="' . $boundary . '"',
        ];
        $body = "--$boundary\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"
            . chunk_split(base64_encode($text))
            . "--$boundary\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"
            . chunk_split(base64_encode($html))
            . "--$boundary--\r\n";
        fwrite($fp, implode("\r\n", $headers) . "\r\n\r\n" . $body . "\r\n.\r\n");
        $cmd(null, 250);
        fwrite($fp, "QUIT\r\n");
    } finally {
        fclose($fp);
    }
}

function send_verification_code(string $to, string $name, string $code): void
{
    $first = explode(' ', trim($name))[0] ?: 'there';
    $text = "Hi $first,\n\nYour KSD Shop verification code is: $code\n\nIt expires in 10 minutes. If you didn't try to create an account, you can ignore this email.\n\n— KSD Shop";
    $safeFirst = htmlspecialchars($first, ENT_QUOTES, 'UTF-8');
    $html = '<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#161a26">'
        . '<h2 style="margin:0 0 12px;color:#1c2a5c">KSD Shop</h2>'
        . "<p>Hi $safeFirst,</p><p>Use this code to finish creating your account:</p>"
        . '<p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#f4f5f8;padding:14px 18px;border-radius:10px;text-align:center;margin:16px 0">' . $code . '</p>'
        . '<p style="color:#6b7286;font-size:13px">The code expires in 10 minutes. If you didn\'t try to create an account, you can ignore this email.</p></div>';
    send_mail($to, "$code is your KSD Shop verification code", $text, $html);
}

// ---------------- Preorder emails ----------------
/** "TCGplayer" or "eBay", from a listing link. */
function _po_source(string $link): string
{
    return str_contains(strtolower((string)parse_url($link, PHP_URL_HOST)), 'tcgplayer') ? 'TCGplayer' : 'eBay';
}

function _po_email_wrap(string $title, string $inner): string
{
    return '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;background:#070a1f;color:#e9ecff;border-radius:14px">'
        . '<h2 style="margin:0 0 4px;color:#3fd4ff">KSD Hobby Shop</h2><p style="margin:0 0 16px;color:#aab1dd">' . htmlspecialchars($title, ENT_QUOTES, 'UTF-8') . '</p>'
        . $inner . '</div>';
}

function _po_lines_html(array $po, bool $prices): string
{
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
    $rows = '';
    foreach ($po['items'] as $i) {
        $sub = ($i['link'] ?? '') !== ''
            ? '<a href="' . $h($i['link']) . '" style="color:#3fd4ff">' . $h(_po_source($i['link'])) . ' listing</a>'
            : $h(trim($i['setName'] . ($i['number'] !== '' ? ' #' . $i['number'] : '')) . ($i['condition'] !== '' ? ' · ' . $i['condition'] : ''));
        $rows .= '<tr><td style="padding:6px 0;border-bottom:1px solid #27306b">' . (int)$i['qty'] . ' × <b>' . $h($i['cardName']) . '</b><br><span style="color:#aab1dd;font-size:12px">'
            . $sub . '</span></td>'
            . ($prices ? '<td style="padding:6px 0;border-bottom:1px solid #27306b;text-align:right;white-space:nowrap">₱' . number_format(($i['unitPrice'] ?? 0) * $i['qty'], 2) . '</td>' : '') . '</tr>';
    }
    if ($prices) {
        $rows .= '<tr><td style="padding:6px 0">Subtotal</td><td style="text-align:right">₱' . number_format($po['subtotal'], 2) . '</td></tr>'
            . '<tr><td style="padding:6px 0">LBC shipping</td><td style="text-align:right">' . ($po['shipping'] > 0 ? '₱' . number_format($po['shipping'], 2) : 'FREE') . '</td></tr>'
            . '<tr><td style="padding:8px 0;font-size:17px"><b>Total</b></td><td style="text-align:right;font-size:17px;color:#3fd4ff"><b>₱' . number_format($po['total'], 2) . '</b></td></tr>';
    }
    return '<table style="width:100%;border-collapse:collapse;font-size:14px;color:#e9ecff">' . $rows . '</table>';
}

function _po_lines_text(array $po, bool $prices): string
{
    $t = '';
    foreach ($po['items'] as $i) {
        $t .= "- {$i['qty']} x {$i['cardName']} (" . (($i['link'] ?? '') !== '' ? $i['link']
                : trim($i['setName'] . ($i['number'] !== '' ? " #{$i['number']}" : '')) . ($i['condition'] !== '' ? ", {$i['condition']}" : '')) . ')'
            . ($prices ? ' — ₱' . number_format(($i['unitPrice'] ?? 0) * $i['qty'], 2) : '') . "\n";
    }
    if ($prices) {
        $t .= "\nSubtotal: ₱" . number_format($po['subtotal'], 2) . "\nLBC shipping: " . ($po['shipping'] > 0 ? '₱' . number_format($po['shipping'], 2) : 'FREE')
            . "\nTOTAL: ₱" . number_format($po['total'], 2) . "\n";
    }
    return $t;
}

/** The invoice the customer pays (link preorders). Found card requests are not emailed: they show under My preorders. */
function send_preorder_invoice(array $po): void
{
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
    $first = explode(' ', trim($po['name']))[0] ?: 'there';
    $link = shop_url('preorder=' . rawurlencode($po['preorderNo']));
    $due = $po['dueDate'] ? date('F j, Y', strtotime($po['dueDate'])) : '';
    $text = "Hi $first,\n\nYour preorder {$po['preorderNo']} is approved. Here is your invoice:\n\n" . _po_lines_text($po, true)
        . ($due ? "\nPlease pay by $due.\n" : '') . "\nHOW TO PAY\n{$po['instructions']}\n"
        . ($po['adminNote'] !== '' ? "\nNote from the shop: {$po['adminNote']}\n" : '')
        . "\nAfter paying, open your preorder and enter the payment reference number and your delivery address:\n$link\n\n"
        . PO_DELIVERY_NOTE . "\n\n— KSD Hobby Shop";
    $html = _po_email_wrap("Invoice for preorder {$po['preorderNo']}",
        '<p>Hi ' . $h($first) . ',</p><p>Your preorder <b>' . $h($po['preorderNo']) . '</b> is approved. Here is your invoice:</p>'
        . _po_lines_html($po, true)
        . ($due ? '<p style="margin:16px 0 0">Please pay by <b>' . $h($due) . '</b>.</p>' : '')
        . '<div style="margin:16px 0;padding:12px 14px;background:#161c4a;border-radius:10px;white-space:pre-line"><b style="color:#3fd4ff">How to pay</b>' . "\n" . $h($po['instructions']) . '</div>'
        . ($po['adminNote'] !== '' ? '<p><b>Note from the shop:</b> ' . $h($po['adminNote']) . '</p>' : '')
        . '<p style="text-align:center;margin:22px 0 6px"><a href="' . $h($link) . '" style="background:#b82f86;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:bold">View invoice &amp; enter payment</a></p>'
        . '<p style="color:#aab1dd;font-size:12px">After paying, enter your payment reference number and your delivery address on the preorder page so we can confirm it.</p>'
        . '<p style="margin:14px 0 0;padding:10px 12px;background:#161c4a;border-radius:10px;font-size:13px"><b style="color:#ffd27a">Delivery time:</b> ' . $h(PO_DELIVERY_NOTE) . '</p>');
    send_mail($po['email'], "Invoice for your preorder {$po['preorderNo']} — ₱" . number_format($po['total'], 2), $text, $html);
}

/** Short status emails to the customer: payment confirmed, or declined. */
function send_preorder_update(array $po, string $kind): void
{
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
    $first = explode(' ', trim($po['name']))[0] ?: 'there';
    $link = shop_url('preorder=' . rawurlencode($po['preorderNo']));
    [$subject, $msg] = match ($kind) {
        'paid' => ["Payment received for {$po['preorderNo']}", !empty($po['requestId'])
            ? 'We received your payment. We’ll ship your card by LBC soon and let you know when it’s on the way.'
            : 'We received your payment and are ordering your cards now. ' . PO_DELIVERY_NOTE . ' We’ll let you know when they ship.'],
        'declined' => ["Update on your preorder {$po['preorderNo']}", 'Sorry, we can’t fill this preorder.' . ($po['adminNote'] !== '' ? ' Reason: ' . $po['adminNote'] : '')],
        'payment_issue' => ["Payment check for preorder {$po['preorderNo']}", 'We couldn’t confirm your payment yet.' . ($po['adminNote'] !== '' ? ' ' . $po['adminNote'] : '') . ' Please check the details and send the reference again.'],
        default => ["Preorder {$po['preorderNo']} is complete", 'Your preorder is complete. Thank you for shopping with us!'],
    };
    $text = "Hi $first,\n\n$msg\n\n" . _po_lines_text($po, $po['total'] > 0) . "\nSee your preorder: $link\n\n— KSD Hobby Shop";
    $html = _po_email_wrap($subject, '<p>Hi ' . $h($first) . ',</p><p>' . $h($msg) . '</p>' . _po_lines_html($po, $po['total'] > 0)
        . '<p style="margin-top:18px"><a href="' . $h($link) . '" style="color:#3fd4ff">See your preorder</a></p>');
    send_mail($po['email'], $subject, $text, $html);
}

/** Tells the shop's own inbox about new preorders and payments to check. */
function notify_shop_preorder(array $po, string $what): void
{
    if (!mail_configured()) return;
    $subject = $what === 'payment'
        ? "Payment submitted: {$po['preorderNo']} ({$po['paymentMethod']} ref {$po['paymentRef']})"
        : "New preorder {$po['preorderNo']} from {$po['name']}";
    $text = ($what === 'payment' ? "{$po['name']} says they paid ₱" . number_format($po['total'], 2) . " via {$po['paymentMethod']}, reference {$po['paymentRef']}.\n"
            . "Deliver to: {$po['address']}\nMobile: {$po['phone']}\n\n"
        : "{$po['name']} ({$po['email']}" . ($po['phone'] !== '' ? ", {$po['phone']}" : '') . ") sent a preorder:\n\n")
        . _po_lines_text($po, $what === 'payment') . ($po['note'] !== '' ? "\nNote: {$po['note']}\n" : '')
        . "\nReview it in the admin dashboard under Preorders.";
    $html = '<pre style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap">' . htmlspecialchars($text, ENT_QUOTES, 'UTF-8') . '</pre>';
    try { send_mail(SMTP_USER, $subject, $text, $html); } catch (Throwable $e) { /* never block the customer */ }
}
