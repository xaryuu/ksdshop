<?php
// Public catalog: active products + sets.
require __DIR__ . '/bootstrap.php';

$products = db()->query(PRODUCT_SELECT . ' WHERE p.is_active = 1 ORDER BY p.id')->fetchAll();
$sets = db()->query('SELECT * FROM sets ORDER BY release_date IS NULL, release_date DESC, name')->fetchAll();

json_out([
    'products' => array_map('product_out', $products),
    'sets' => array_map('set_out', $sets),
    'freeShip' => FREE_SHIP_THRESHOLD,
    'shipFee' => SHIP_FEE,
]);
