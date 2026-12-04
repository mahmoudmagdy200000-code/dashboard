<?php
$src = new PDO('mysql:host=127.0.0.1;port=43388;dbname=assab_d_p18', 'root', '', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$tables = $src->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
$dst = new PDO("mysql:host=127.0.0.1;port=43388", 'root', '', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$dst->exec("DROP DATABASE IF EXISTS `assab_rc_uat`; CREATE DATABASE `assab_rc_uat` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; USE `assab_rc_uat`; SET FOREIGN_KEY_CHECKS=0;");
foreach ($tables as $t) {
    $row = $src->query("SHOW CREATE TABLE `$t`")->fetch(PDO::FETCH_ASSOC);
    $createSql = $row['Create Table'] ?? $row['Create View'] ?? null;
    if ($createSql) { $dst->exec($createSql); }
}
$migs = $src->query('SELECT migration, batch FROM migrations')->fetchAll(PDO::FETCH_ASSOC);
$stmt = $dst->prepare('INSERT INTO migrations (migration, batch) VALUES (?, ?)');
foreach ($migs as $m) { $stmt->execute([$m['migration'], $m['batch']]); }
$dst->exec('SET FOREIGN_KEY_CHECKS=1;');
echo "assab_rc_uat ready: " . count($tables) . " tables\n";
