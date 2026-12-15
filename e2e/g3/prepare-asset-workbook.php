<?php

declare(strict_types=1);

use PhpOffice\PhpSpreadsheet\IOFactory;
use PhpOffice\PhpSpreadsheet\Writer\Xlsx;

// Fill the template downloaded through Chromium. All inputs are synthetic.
require getenv('ASSAB_BACKEND_DIR').'/vendor/autoload.php';

[, $template, $destination, $branch, $prefix] = $argv;
$book = IOFactory::load($template);
$sheet = $book->getSheet(0);
$headers = ['Asset Name', 'Category', 'Branch ID', 'Invoice Number', 'Cost (SAR)', 'Useful Life (Months)', 'Custodian', 'Notes'];
$headerRow = array_search($headers, $sheet->toArray(), true);
if ($headerRow === false) {
    throw new RuntimeException('Unexpected headers in downloaded accounting workbook.');
}
$first = $headerRow + 2;
$sheet->fromArray([
    [$prefix.' selected', 'kitchen', $branch, 'G3-1', 12.34, 60, 'Fixture', 'Selected'],
    [$prefix.' unselected', 'kitchen', $branch, 'G3-2', 75.00, 48, 'Fixture', 'Unselected'],
    [$prefix.' invalid', 'invalid-category', $branch, 'G3-3', 35.00, 60, 'Fixture', 'Invalid'],
], null, 'A'.$first);
(new Xlsx($book))->save($destination);
$book->disconnectWorksheets();
