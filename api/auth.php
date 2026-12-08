<?php
// Accounts for customers and admins (same table, different role).
require __DIR__ . '/bootstrap.php';
require __DIR__ . '/mailer.php';

const CODE_TTL_MIN = 10;      // code expires after 10 minutes
const CODE_MAX_TRIES = 5;     // wrong guesses allowed per code
const RESEND_WAIT_SEC = 60;   // wait between emails
const MAX_SENDS = 5;          // emails per sign-up attempt

function admin_exists(): bool
{
    return (bool)db()->query("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1")->fetchColumn();
}

function login_as(int $id): void
{
    session_regenerate_id(true);
    $_SESSION['uid'] = $id;
    unset($_SESSION['fails']);
}

function validate_account(array $in): array
{
    $name = str_in($in, 'name', 120, true, 'Name');
    $email = strtolower(str_in($in, 'email', 190, true, 'Email'));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) throw new ApiError('Please enter a valid email address.');
    $phone = preg_replace('/[\s-]/', '', str_in($in, 'phone', 20));
    if ($phone !== '' && !preg_match('/^(09|\+639)\d{9}$/', $phone)) throw new ApiError('Please enter a valid PH mobile number (e.g. 0917 123 4567).');
    $pw = (string)($in['password'] ?? '');
    if (strlen($pw) < 8) throw new ApiError('Password must be at least 8 characters.');
    $s = db()->prepare('SELECT 1 FROM users WHERE email = ?');
    $s->execute([$email]);
    if ($s->fetchColumn()) throw new ApiError('An account with that email already exists. Please sign in.');
    return [$name, $email, $phone, password_hash($pw, PASSWORD_DEFAULT)];
}

switch (action()) {
    case 'me':
        json_out(['user' => public_user(current_user()), 'csrf' => $_SESSION['csrf'], 'needsSetup' => !admin_exists()]);

    case 'login':
        require_post();
        $fails = $_SESSION['fails'] ?? ['n' => 0, 't' => time()];
        if (time() - $fails['t'] > 600) $fails = ['n' => 0, 't' => time()];
        if ($fails['n'] >= 8) throw new ApiError('Too many attempts. Please wait 10 minutes and try again.', 429);
        $in = input();
        $email = strtolower(str_in($in, 'email', 190));
        $s = db()->prepare('SELECT * FROM users WHERE email = ?');
        $s->execute([$email]);
        $u = $s->fetch();
        if (!$u || !password_verify((string)($in['password'] ?? ''), $u['password_hash'])) {
            $fails['n']++;
            $_SESSION['fails'] = $fails;
            throw new ApiError('Incorrect email or password.', 401);
        }
        if (!empty($in['admin']) && $u['role'] !== 'admin') throw new ApiError('This account does not have admin access.', 403);
        login_as((int)$u['id']);
        json_out(['user' => public_user($u)]);

    case 'register':
        // Step 1: check the details, email a 6-digit code. The account is created only after the code is confirmed.
        require_post();
        [$name, $email, $phone, $hash] = validate_account(input());
        $pdo = db();
        $s = $pdo->prepare('SELECT sends, created_at, TIMESTAMPDIFF(SECOND, last_sent_at, NOW()) AS since_sent,
            TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age FROM email_verifications WHERE email = ?');
        $s->execute([$email]);
        $prev = $s->fetch();
        if ($prev) {
            $wait = RESEND_WAIT_SEC - (int)$prev['since_sent'];
            if ($wait > 0) throw new ApiError("Please wait $wait seconds before requesting another code.", 429);
            if ((int)$prev['sends'] >= MAX_SENDS && (int)$prev['age'] < 3600) {
                throw new ApiError('Too many codes requested for this email. Please try again in an hour.', 429);
            }
        }
        $code = str_pad((string)random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        send_verification_code($email, $name, $code);
        $keepCount = $prev && (int)$prev['age'] < 3600;
        $pdo->prepare('REPLACE INTO email_verifications (email, name, phone, password_hash, code_hash, attempts, sends, expires_at, last_sent_at, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, NOW() + INTERVAL ' . CODE_TTL_MIN . ' MINUTE, NOW(), ' . ($keepCount ? '?' : 'NOW()') . ')')
            ->execute(array_merge([$email, $name, $phone, $hash, password_hash($code, PASSWORD_DEFAULT), $keepCount ? (int)$prev['sends'] + 1 : 1],
                $keepCount ? [$prev['created_at']] : []));
        json_out(['pending' => true, 'email' => $email, 'resendIn' => RESEND_WAIT_SEC, 'expiresIn' => CODE_TTL_MIN * 60]);

    case 'register_resend':
        require_post();
        $email = strtolower(str_in(input(), 'email', 190, true, 'Email'));
        $pdo = db();
        $s = $pdo->prepare('SELECT *, TIMESTAMPDIFF(SECOND, last_sent_at, NOW()) AS since_sent FROM email_verifications WHERE email = ?');
        $s->execute([$email]);
        $p = $s->fetch();
        if (!$p) throw new ApiError('Please start your sign-up again.', 404);
        $wait = RESEND_WAIT_SEC - (int)$p['since_sent'];
        if ($wait > 0) throw new ApiError("Please wait $wait seconds before requesting another code.", 429);
        if ((int)$p['sends'] >= MAX_SENDS) throw new ApiError('Too many codes requested for this email. Please try again in an hour.', 429);
        $code = str_pad((string)random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        send_verification_code($email, $p['name'], $code);
        $pdo->prepare('UPDATE email_verifications SET code_hash = ?, attempts = 0, sends = sends + 1,
            expires_at = NOW() + INTERVAL ' . CODE_TTL_MIN . ' MINUTE, last_sent_at = NOW() WHERE email = ?')
            ->execute([password_hash($code, PASSWORD_DEFAULT), $email]);
        json_out(['pending' => true, 'email' => $email, 'resendIn' => RESEND_WAIT_SEC]);

    case 'register_verify':
        // Step 2: confirm the code, then create the account and sign in.
        require_post();
        $in = input();
        $email = strtolower(str_in($in, 'email', 190, true, 'Email'));
        $code = preg_replace('/\D/', '', (string)($in['code'] ?? ''));
        if (strlen($code) !== 6) throw new ApiError('Enter the 6-digit code from the email.');
        $pdo = db();
        $pdo->beginTransaction();
        $s = $pdo->prepare('SELECT *, expires_at < NOW() AS expired FROM email_verifications WHERE email = ? FOR UPDATE');
        $s->execute([$email]);
        $p = $s->fetch();
        if (!$p) { $pdo->rollBack(); throw new ApiError('Please start your sign-up again.', 404); }
        if ($p['expired']) { $pdo->rollBack(); throw new ApiError('This code has expired. Tap "Resend code" to get a new one.', 410); }
        if ((int)$p['attempts'] >= CODE_MAX_TRIES) { $pdo->rollBack(); throw new ApiError('Too many wrong codes. Tap "Resend code" to get a new one.', 429); }
        if (!password_verify($code, $p['code_hash'])) {
            $pdo->prepare('UPDATE email_verifications SET attempts = attempts + 1 WHERE email = ?')->execute([$email]);
            $pdo->commit();
            $left = CODE_MAX_TRIES - (int)$p['attempts'] - 1;
            throw new ApiError($left > 0 ? "That code isn't right. $left " . ($left === 1 ? 'try' : 'tries') . ' left.' : 'Too many wrong codes. Tap "Resend code" to get a new one.', 400);
        }
        $chk = $pdo->prepare('SELECT 1 FROM users WHERE email = ?');
        $chk->execute([$email]);
        if ($chk->fetchColumn()) { $pdo->rollBack(); throw new ApiError('An account with that email already exists. Please sign in.'); }
        $pdo->prepare("INSERT INTO users (name, email, phone, password_hash, role, email_verified_at) VALUES (?, ?, ?, ?, 'customer', NOW())")
            ->execute([$p['name'], $email, $p['phone'], $p['password_hash']]);
        $id = (int)$pdo->lastInsertId();
        $pdo->prepare('DELETE FROM email_verifications WHERE email = ?')->execute([$email]);
        $pdo->commit();
        login_as($id);
        json_out(['user' => ['id' => $id, 'name' => $p['name'], 'email' => $email, 'phone' => $p['phone'], 'role' => 'customer']]);

    case 'setup_admin':
        // First-run only: creates the first admin account.
        require_post();
        if (admin_exists()) throw new ApiError('An admin account already exists. Please sign in.', 403);
        [$name, $email, $phone, $hash] = validate_account(input());
        db()->prepare("INSERT INTO users (name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, 'admin')")
            ->execute([$name, $email, $phone, $hash]);
        $id = (int)db()->lastInsertId();
        login_as($id);
        json_out(['user' => ['id' => $id, 'name' => $name, 'email' => $email, 'phone' => $phone, 'role' => 'admin']]);

    case 'logout':
        require_post();
        unset($_SESSION['uid']);
        session_regenerate_id(true);
        json_out(['ok' => true]);

    default:
        throw new ApiError('Unknown action', 404);
}
