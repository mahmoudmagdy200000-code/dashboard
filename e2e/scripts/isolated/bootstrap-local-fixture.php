<?php

/**
 * MODE B ONLY — builds the ASSAB harness fixture inside a DISPOSABLE local
 * SQLite file so the Playwright API layer can be exercised against a real
 * Laravel process without touching staging.
 *
 * Usage (from anywhere):
 *   ASSAB_E2E_FIXTURE_PASSWORD=... php bootstrap-local-fixture.php /path/to/backend <namespace>
 *
 * Refuses unless:
 *   - APP_ENV is not staging/production;
 *   - DB_CONNECTION=sqlite and DB_DATABASE is an absolute *.sqlite file whose
 *     basename starts with "assab-e2e-" (a disposable file created by run-isolated.sh).
 *
 * It reuses the backend's own StagingHarnessProvisioner (same identities and
 * deterministic UUIDs as the staging fixture), the canonical role seeder, the
 * existing MobileCashierMirrorService (the step `asab:mirror-mobile-cashiers`
 * performs) and creates exactly one synthetic aggregator. No financial rows.
 * Prints a secret-free JSON manifest on stdout.
 */

[$script, $backend, $namespace] = $argv + [null, null, 'assab-e2e-local'];

$fail = static function (string $message): never {
    fwrite(STDERR, "REFUSED: {$message}\n");
    exit(2);
};

if (! is_string($backend) || ! is_file($backend.'/artisan')) {
    $fail('first argument must be the backend checkout (directory containing artisan).');
}
$env = getenv('APP_ENV') ?: '';
if (in_array(strtolower($env), ['staging', 'production', 'prod'], true)) {
    $fail("APP_ENV={$env} is not allowed for the isolated bootstrap.");
}
if (getenv('DB_CONNECTION') !== 'sqlite') {
    $fail('DB_CONNECTION must be sqlite.');
}
$database = (string) getenv('DB_DATABASE');
if (! str_starts_with($database, '/') || ! str_ends_with($database, '.sqlite')
    || ! str_starts_with(basename($database), 'assab-e2e-') || ! is_file($database)) {
    $fail('DB_DATABASE must be an existing absolute disposable file named assab-e2e-*.sqlite.');
}
$password = (string) getenv('ASSAB_E2E_FIXTURE_PASSWORD');
if (strlen($password) < 16) {
    $fail('ASSAB_E2E_FIXTURE_PASSWORD must be supplied via the environment (>= 16 chars).');
}
if (! preg_match('/\A[a-z0-9][a-z0-9-]{2,62}\z/', $namespace)) {
    $fail('invalid namespace.');
}

require $backend.'/vendor/autoload.php';
$app = require $backend.'/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$connection = Illuminate\Support\Facades\DB::connection();
if ($connection->getDriverName() !== 'sqlite' || realpath($connection->getDatabaseName()) !== realpath($database)) {
    $fail('live connection is not the disposable SQLite file.');
}

(new Modules\Admin\Database\Seeders\AsabRolePermissionSeeder())->run();
$provisioner = app(Modules\Admin\Services\Testing\StagingHarnessProvisioner::class);
$manifest = $provisioner->provision($namespace, $password);
$secondary = $provisioner->provision($namespace.'-b', $password);
if (getenv('ASSAB_E2E_PROCUREMENT_FIXTURE') === '1') {
    (new Modules\FixedAssets\Database\Seeders\AssetTypeSeeder())->run();
    $buyer = new Modules\Admin\Models\AsabUser;
    $buyer->forceFill([
        'company_id' => $manifest['companyId'],
        'name' => '[HARNESS] Procurement',
        'email' => $namespace.'.procurement@fixture.invalid',
        'password' => $password,
        'status' => 'active',
    ])->save();
    $buyer->companyMemberships()->create([
        'company_id' => $manifest['companyId'],
        'role_key' => 'procurement',
        'brand_id' => $manifest['brandId'],
        'status' => 'active',
        'accepted_at' => now(),
    ]);
    $buyer->roleAssignments()->create([
        'role_key' => 'procurement',
        'scope' => 'brand',
        'brand_ids' => [$manifest['brandId']],
        'restaurant_ids' => [$manifest['restaurantId']],
        'branch_ids' => [$manifest['branchId']],
        'module_keys' => [],
    ]);

    $owner = Modules\Admin\Models\AsabUser::create([
        'company_id' => $manifest['companyId'],
        'name' => '[HARNESS] Purchasing Brand Owner',
        'email' => $namespace.'.purchasing-owner@fixture.invalid',
        'password' => $password,
        'status' => 'active',
    ]);
    $owner->companyMemberships()->create([
        'company_id' => $manifest['companyId'],
        'role_key' => 'brand-owner',
        'brand_id' => $manifest['brandId'],
        'status' => 'active',
        'accepted_at' => now(),
    ]);
    $owner->roleAssignments()->create([
        'role_key' => 'brand-owner',
        'scope' => 'brand',
        'brand_ids' => [$manifest['brandId']],
    ]);

    $mobileOwner = Modules\BrandOwner\Models\BrandOwner::create([
        'name' => $owner->name,
        'email' => $owner->email,
        'password' => $password,
        'status' => 'active',
        'is_active' => true,
        'is_first_login' => false,
    ]);
    Modules\Admin\Models\AsabIdentityMap::create([
        'company_id' => $manifest['companyId'],
        'entity_type' => Modules\Admin\Models\AsabIdentityMap::ENTITY_BRAND_OWNER,
        'dashboard_type' => 'asab_user',
        'dashboard_id' => $owner->id,
        'legacy_type' => 'brand_owner',
        'legacy_id' => $mobileOwner->id,
        'match_method' => 'email',
        'linked_email' => $owner->email,
        'source' => 'test',
        'linked_at' => now(),
    ]);

    // Match the MySQL custody migration: these polymorphic actor IDs may be owners.
    // The production migration explicitly skips dropping these two obsolete SQLite FKs.
    Illuminate\Support\Facades\Schema::table('custody_requests', function ($table) {
        $table->dropForeign(['approved_by']);
        $table->dropForeign(['rejected_by']);
    });

    $liabilityEmployee = Modules\Admin\Models\Employee::create([
        'company_id' => $manifest['companyId'],
        'branch_id' => $manifest['branchId'],
        'emp_number' => '6001',
        'name' => '[HARNESS] Expense Workflow Employee',
        'role' => 'Branch staff',
        'status' => 'active',
    ]);

    $damageCashier = Modules\Cashier\Models\Cashier::create([
        'name' => $liabilityEmployee->name,
        'email' => $namespace.'.damage-responsible@fixture.invalid',
        'password' => $password,
        'branch_id' => $manifest['branchId'],
        'created_by' => $manifest['branchManagerId'],
        'status' => 'active',
    ]);

    // Supplier identities only. Catalog products and prices are created through the UI.
    foreach (['a', 'b'] as $tag) {
        $email = $namespace.'.supplier-'.$tag.'@fixture.invalid';
        $supplierUser = Modules\Admin\Models\AsabUser::create([
            'company_id' => $manifest['companyId'],
            'name' => 'Synthetic Supplier '.strtoupper($tag),
            'email' => $email,
            'password' => $password,
            'status' => 'active',
        ]);
        $supplierUser->companyMemberships()->create([
            'company_id' => $manifest['companyId'], 'role_key' => 'supplier',
            'status' => 'active', 'accepted_at' => now(),
        ]);
        $supplierUser->roleAssignments()->create(['role_key' => 'supplier', 'scope' => 'all']);
        $supplier = Modules\Admin\Models\AsabSupplier::create([
            'company_id' => $manifest['companyId'], 'name' => $supplierUser->name,
            'contact_email' => $email, 'user_id' => $supplierUser->id, 'status' => 'active',
        ]);
        app(Modules\Admin\Services\ProcurementCatalogBridgeService::class)->provisionSupplier($supplier);
        // The legacy supplier return API uses a separate authenticated identity.
        Modules\Supplier\Models\Supplier::findOrFail($supplier->legacy_supplier_id)
            ->forceFill(['password' => $password, 'is_first_login' => false])->save();

    }

    // Branch B is in the same company; the existing accountant fixture remains scoped to A.
    $branchA = Modules\Branch\Models\Branch::findOrFail($manifest['branchId']);
    $branchB = $branchA->replicate(['code']);
    $branchB->forceFill(['name' => '[HARNESS] Purchasing B', 'asab_restaurant_id' => null])->save();
    Modules\BranchManagers\Models\BranchManager::create([
        'name' => '[HARNESS] Purchasing Branch B',
        'email' => $namespace.'.purchasing-branch-b@fixture.invalid',
        'password' => $password, 'branch_id' => $branchB->id,
        'status' => 'active', 'is_active' => true, 'is_first_login' => false,
    ]);
    foreach (['branch' => 'report-branch-b', 'accountant' => 'report-accountant-b'] as $role => $suffix) {
        $reportActor = Modules\Admin\Models\AsabUser::create([
            'company_id' => $manifest['companyId'],
            'name' => '[HARNESS] Branch B '.$role,
            'email' => $namespace.'.'.$suffix.'@fixture.invalid',
            'password' => $password,
            'status' => 'active',
        ]);
        $reportActor->companyMemberships()->create([
            'company_id' => $manifest['companyId'], 'role_key' => $role,
            'brand_id' => $manifest['brandId'], 'branch_id' => $branchB->id,
            'status' => 'active', 'accepted_at' => now(),
        ]);
        $reportActor->roleAssignments()->create([
            'role_key' => $role, 'scope' => 'branch', 'branch_ids' => [$branchB->id],
        ]);
    }

    $scopeUser = Modules\Admin\Models\AsabUser::create([
        'company_id' => $manifest['companyId'],
        'name' => '[HARNESS] Account Scope Transition',
        'email' => $namespace.'.role-transition@fixture.invalid',
        'password' => $password,
        'status' => 'active',
    ]);
    $scopeUser->companyMemberships()->create([
        'company_id' => $manifest['companyId'], 'role_key' => 'accountant',
        'brand_id' => $manifest['brandId'], 'branch_id' => $manifest['branchId'],
        'status' => 'active', 'accepted_at' => now(),
    ]);
    $scopeUser->roleAssignments()->create([
        'role_key' => 'accountant', 'scope' => 'brand', 'brand_ids' => [$manifest['brandId']],
    ]);

    // Opening quantities and sender cost only. The test creates the transfer through HTTP.
    $transferItems = [];
    foreach ([['kg', 50, 1175], ['piece', 100, 225]] as [$unit, $quantity, $cost]) {
        $item = Modules\Purchase\Models\Item::create([
            'name' => '[HARNESS] Transfer '.$unit, 'unit_of_measurement' => $unit, 'is_active' => true,
        ]);
        foreach ([$branchA, $branchB] as $branch) {
            Modules\Purchase\Models\BranchItem::create([
                'branch_id' => $branch->id, 'item_id' => $item->id, 'quantity' => $quantity, 'unit_price' => $cost / 100,
            ]);
            Modules\Purchase\Models\BranchInventory::create([
                'branch_id' => $branch->id, 'item_id' => $item->id, 'available_quantity' => $quantity,
            ]);
        }
        app(Modules\Admin\Services\MonthlyWeightedCostService::class)->recalculate(
            $manifest['companyId'], $branchB->id, $item->id, now()->format('Y-m'),
            $quantity, $quantity * $cost, 0, 0, 0, 0,
            Modules\Inventory\Models\InventoryMonthlyCost::STATUS_APPROVED, $buyer->id,
        );
        $transferItems[] = ['id' => $item->id, 'opening' => $quantity, 'costHalalas' => $cost, 'unit' => $unit];
    }
    $closeItems = [];
    foreach (['count', 'waste'] as $purpose) {
        $item = Modules\Purchase\Models\Item::create([
            'name' => 'UAT isolated inventory '.$purpose, 'unit_of_measurement' => 'kg', 'is_active' => true,
        ]);
        Modules\Purchase\Models\BranchItem::create([
            'branch_id' => $branchA->id, 'item_id' => $item->id, 'quantity' => 10, 'unit_price' => 10,
        ]);
        Modules\Purchase\Models\BranchInventory::create([
            'branch_id' => $branchA->id, 'item_id' => $item->id, 'available_quantity' => 10,
        ]);
        $closeItems[$purpose] = $item->id;
    }


}


// The lifecycle starts after activation. This is confined to the disposable database.
Modules\BranchManagers\Models\BranchManager::query()
    ->whereKey([$manifest['branchManagerId'], $secondary['branchManagerId']])
    ->update(['is_first_login' => false]);

$cashier = Modules\Cashier\Models\Cashier::query()->findOrFail($manifest['legacyDependencies']['cashierId']);
$employee = app(Modules\Admin\Services\MobileCashierMirrorService::class)->mirror($cashier);

$aggregator = Modules\Aggregator\Models\Aggregator::query()->firstOrCreate(
    ['code' => 'E2E-AGG'],
    ['name' => '[E2E] Delivery App', 'is_active' => true, 'commission_rate' => 0],
);

// Mode B only: extra synthetic shift templates so regression scenarios each get
// their own (cashier, template, date) slot. Staging fixtures do NOT have these;
// regression tests that need them report BLOCKED there.
$clock = now(config('app.timezone', 'Asia/Riyadh'));
$clock = $clock->hour === 23 ? $clock->copy()->setTime(22, 45) : $clock;
$primary = Modules\Shift\Models\Shift::query()->findOrFail($manifest['legacyDependencies']['shiftTemplateId']);
$primary->forceFill([
    'start_time' => $clock->format('H:i:s'),
    'end_time' => $clock->copy()->addMinutes(20)->format('H:i:s'),
])->save();
$regressionTemplates = [];
foreach ([30, 60, 65, 70, 75, 80] as $index => $offset) {
    $name = '[E2E-REG] '.($index + 1);
    $start = $clock->copy()->addMinutes($offset)->format('H:i:s');
    $end = $clock->copy()->addMinutes($offset + 20)->format('H:i:s');
    $tpl = Modules\Shift\Models\Shift::query()->firstOrNew(['branch_id' => $manifest['branchId'], 'name' => $name]);
    $tpl->forceFill(['start_time' => $start, 'end_time' => $end, 'is_active' => true, 'opening_float' => '0.00'])->save();
    $regressionTemplates[] = $tpl->id;
}

echo json_encode([
    'mode' => 'ISOLATED_LOCAL_SQLITE',
    'regressionTemplateIds' => $regressionTemplates,
    'namespace' => $manifest['namespace'],
    'companyId' => $manifest['companyId'],
    'branchId' => $manifest['branchId'],
    'secondary' => array_intersect_key($secondary, array_flip(['namespace', 'companyId', 'branchId'])),
    'purchasingBranchBId' => $branchB->id ?? null,
    'transferItems' => $transferItems ?? [],
    'inventoryCloseItems' => $closeItems ?? [],
    'branchManagerId' => $manifest['branchManagerId'],
    'cashierId' => $manifest['legacyDependencies']['cashierId'],
    'shiftTemplateId' => $manifest['legacyDependencies']['shiftTemplateId'],
    'cashierEmployeeId' => $employee?->id,
    'liabilityEmployeeId' => $liabilityEmployee->id ?? null,
    'damageCashierId' => $damageCashier->id ?? null,
    'aggregatorId' => $aggregator->id,
    'definitionSha256' => $manifest['definitionSha256'],
    'plaintextCredentialIncluded' => false,
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES).PHP_EOL;

