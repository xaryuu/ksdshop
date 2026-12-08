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
