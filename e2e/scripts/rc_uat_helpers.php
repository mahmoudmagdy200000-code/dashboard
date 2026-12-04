<?php
declare(strict_types=1);

putenv('DB_CONNECTION=mysql');
putenv('DB_HOST=127.0.0.1');
putenv('DB_PORT=43388');
putenv('DB_DATABASE=assab_rc_uat');
putenv('DB_USERNAME=root');
putenv('DB_PASSWORD=');
putenv('APP_ENV=local');

$rcBeRoot = getenv('RC_BE_ROOT') ?: dirname(__DIR__, 4) . '/worktrees_rc/rc_be';
require $rcBeRoot . '/vendor/autoload.php';
$app = require $rcBeRoot . '/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Modules\Admin\Models\AsabBrand;
use Modules\Admin\Models\AsabCompany;
use Modules\Admin\Models\AsabRestaurant;
use Modules\Admin\Models\AsabUser;
use Modules\Admin\Models\AsabUserRole;
use Modules\Admin\Models\CashCustody;
use Modules\Admin\Models\CompanySubscription;
use Modules\Admin\Models\CompanyUser;
use Modules\Admin\Models\Operation;
use Modules\Admin\Models\Plan;
use Modules\Admin\Models\SettlementRequest;
use Modules\Admin\Models\Shift as AdminShift;
use Modules\Branch\Models\Branch;
use Modules\BranchManagers\Models\BranchManager;
use Modules\Cashier\Models\Cashier;
use Modules\Shift\Models\CashierShift;
use Modules\Shift\Models\Shift;
use Modules\Supplier\Models\Supplier;

$cmd = $argv[1] ?? '';

function makePortalUser(string $companyId, string $role, string $email, string $password, ?string $brandId = null, ?string $branchId = null): AsabUser
{
    $u = AsabUser::create([
        'company_id' => $companyId,
        'name' => $email,
        'email' => $email,
        'password' => $password,
        'status' => 'active',
    ]);
    AsabUserRole::create([
        'user_id' => $u->id,
        'role_key' => $role,
        'scope' => $branchId ? 'branch' : ($brandId ? 'brand' : 'all'),
        'brand_ids' => $brandId ? [$brandId] : [],
        'branch_ids' => $branchId ? [$branchId] : [],
        'module_keys' => in_array($role, ['accountant', 'head'], true)
            ? ['sales', 'expenses', 'purchases', 'inventory', 'custody', 'shifts']
            : [],
    ]);
    CompanyUser::create([
        'company_id' => $companyId,
        'user_id' => $u->id,
        'role_key' => $role,
        'brand_id' => $brandId,
        'branch_id' => $branchId,
        'status' => 'active',
    ]);
    return $u;
}

if ($cmd === 'bootstrap-companies') {
    $pw = getenv('UAT_PASSWORD');
    if (!is_string($pw) || $pw === '') {
        fwrite(STDERR, "UAT_PASSWORD env is required\n");
        exit(1);
    }
    $plan = Plan::where('code', 'enterprise')->firstOrFail();

    $coA = AsabCompany::create([
        'name' => 'Alpha Food Co',
        'name_ar' => 'شركة ألفا للأغذية',
        'name_en' => 'Alpha Food Co',
        'status' => 'active',
    ]);
    CompanySubscription::create([
        'company_id' => $coA->id,
        'plan_id' => $plan->id,
        'status' => 'active',
        'billing_cycle' => 'monthly',
        'start_date' => now()->subDay(),
        'current_period_start' => now()->subDay(),
        'current_period_end' => now()->addYear(),
        'days_remaining' => 365,
        'auto_renew' => true,
    ]);

    $coB = AsabCompany::create([
        'name' => 'Beta Coffee Co',
        'name_ar' => 'شركة بيتا للقهوة',
        'name_en' => 'Beta Coffee Co',
        'status' => 'active',
    ]);
    CompanySubscription::create([
        'company_id' => $coB->id,
        'plan_id' => $plan->id,
        'status' => 'active',
        'billing_cycle' => 'monthly',
        'start_date' => now()->subDay(),
        'current_period_start' => now()->subDay(),
        'current_period_end' => now()->addYear(),
        'days_remaining' => 365,
        'auto_renew' => true,
    ]);

    $brandA = AsabBrand::create(['company_id' => $coA->id, 'name' => 'Alpha Burger', 'abbr' => 'AB']);
    $restA = AsabRestaurant::create(['company_id' => $coA->id, 'brand_id' => $brandA->id, 'name' => 'Alpha Main']);
    $approvedBranch = Branch::create([
        'id' => (string) Str::uuid(),
        'name' => 'Alpha Riyadh',
        'location' => 'Riyadh',
        'asab_company_id' => $coA->id,
        'asab_brand_id' => $brandA->id,
        'asab_restaurant_id' => $restA->id,
        'asab_review_status' => 'approved',
        'status' => 'active',
        'is_active' => true,
    ]);
    $pendingBranch = Branch::create([
        'id' => (string) Str::uuid(),
        'name' => 'Alpha Pending Branch',
        'location' => 'Dammam',
        'asab_company_id' => $coA->id,
        'asab_brand_id' => $brandA->id,
        'asab_restaurant_id' => $restA->id,
        'asab_review_status' => 'pending_review',
        'status' => 'inactive',
        'is_active' => false,
    ]);

    $caA = makePortalUser($coA->id, 'company-admin', 'ca-alpha@uat.test', $pw);
    $boA = makePortalUser($coA->id, 'brand-owner', 'bo-alpha@uat.test', $pw, $brandA->id);
    $brandA->update(['owner_user_id' => $boA->id]);
    $accA = makePortalUser($coA->id, 'accountant', 'acc-alpha@uat.test', $pw, $brandA->id);
    $headA = makePortalUser($coA->id, 'head', 'head-alpha@uat.test', $pw);
    $caB = makePortalUser($coB->id, 'company-admin', 'ca-beta@uat.test', $pw);

    $shiftTemplate = Shift::create([
        'name' => 'Morning Shift',
        'start_time' => '08:00',
        'end_time' => '16:00',
        'branch_id' => $approvedBranch->id,
        'is_active' => true,
        'opening_float' => 200.00,
    ]);

    $custody = CashCustody::create([
        'company_id' => $coA->id,
        'branch_id' => $approvedBranch->id,
        'custodian_user_id' => $accA->id,
        'custodian_name' => 'Alpha Custody',
        'amount' => 100000,
        'used' => 25000,
        'status' => 'active',
    ]);

    echo json_encode([
        'coAId' => $coA->id,
        'coBId' => $coB->id,
        'brandAId' => $brandA->id,
        'restAId' => $restA->id,
        'approvedBranchId' => $approvedBranch->id,
        'pendingBranchId' => $pendingBranch->id,
        'shiftTemplateId' => $shiftTemplate->id,
        'custodyId' => $custody->id,
        'caAEmail' => $caA->email,
        'boAEmail' => $boA->email,
        'accAEmail' => $accA->email,
        'headAEmail' => $headA->email,
        'caBEmail' => $caB->email,
    ], JSON_UNESCAPED_UNICODE);
    exit(0);
}

if ($cmd === 'create-cashier') {
    $bmEmail = $argv[2] ?? '';
    $cashierEmail = $argv[3] ?? '';
    $pw = getenv('UAT_PASSWORD');
    if (!is_string($pw) || $pw === '') {
        fwrite(STDERR, "UAT_PASSWORD env is required\n");
        exit(1);
    }
    $bm = BranchManager::where('email', $bmEmail)->firstOrFail();
    $cashier = Cashier::create([
        'id' => (string) Str::uuid(),
        'name' => 'UAT Cashier Alpha',
        'email' => $cashierEmail,
        'password' => $pw,
        'phone' => '+96650' . substr((string) time(), -7),
        'branch_id' => $bm->branch_id,
        'created_by' => $bm->id,
        'status' => 'active',
        'is_active' => true,
    ]);
    \Modules\Cashier\Events\CashierCreatedEvent::dispatch($cashier, $pw);
    echo json_encode(['cashierId' => $cashier->id, 'email' => $cashier->email]);
    exit(0);
}

if ($cmd === 'list-sups') {
    echo json_encode([
        'asab_users' => DB::table('asab_users')->where('email', 'like', 'sup-%')->get(['id', 'email', 'company_id', 'status']),
        'asab_suppliers' => DB::table('asab_suppliers')->get(['id', 'name', 'contact_email', 'legacy_supplier_id', 'user_id']),
        'suppliers' => DB::table('suppliers')->get(['id', 'name', 'email', 'status', 'is_active']),
    ], JSON_UNESCAPED_UNICODE);
    exit(0);
}

if ($cmd === 'list-ops') {
    $rows = Operation::query()->get(['id', 'public_id', 'module_key', 'source_module', 'source_id', 'status', 'amount']);
    echo json_encode($rows->toArray(), JSON_UNESCAPED_UNICODE);
    exit(0);
}

if ($cmd === 'get-invite-token') {
    $email = $argv[2] ?? '';
    $row = DB::table('asab_company_invitations')
        ->where('email', $email)
        ->orderByDesc('created_at')
        ->first();
    if (!$row) {
        fwrite(STDERR, "No invitation found for $email\n");
        exit(1);
    }
    echo json_encode([
        'id' => $row->id,
        'token' => $row->token,
        'email' => $row->email,
        'role_key' => $row->role_key,
        'branch_id' => $row->branch_id,
    ]);
    exit(0);
}

if ($cmd === 'verify-state') {
    $custodyId = $argv[2] ?? '';
    $opId = $argv[3] ?? '';
    $bmEmail = $argv[4] ?? '';
    $supEmail = $argv[5] ?? '';
    $shiftId = $argv[6] ?? '';

    $custody = CashCustody::findOrFail($custodyId);
    $settlementCount = SettlementRequest::where('custody_id', $custodyId)->count();
    $op = Operation::findOrFail($opId);
    $bmPortal = AsabUser::where('email', $bmEmail)->first();
    $bmMobile = BranchManager::where('email', $bmEmail)->first();
    $supPortal = AsabUser::where('email', $supEmail)->first();
    $supMobile = Supplier::where('email', $supEmail)->first();
    $shift = $shiftId ? CashierShift::find($shiftId) : null;

    echo json_encode([
        'settlementCount' => $settlementCount,
        'custodyAmountHalalas' => (int) $custody->amount,
        'custodyUsedHalalas' => (int) $custody->used,
        'custodyBalanceHalalas' => (int) ($custody->amount - $custody->used),
        'opId' => $op->id,
        'opPublicId' => $op->public_id,
        'opModuleKey' => $op->module_key,
        'opStatus' => $op->status,
        'bmPortalId' => $bmPortal?->id,
        'bmMobileId' => $bmMobile?->id,
        'bmBranchId' => $bmMobile?->branch_id,
        'supPortalId' => $supPortal?->id,
        'supMobileId' => $supMobile?->id,
        'shiftId' => $shift?->id,
        'shiftStatus' => $shift?->status,
        'shiftTotalSales' => $shift?->total_sales,
    ], JSON_UNESCAPED_UNICODE);
    exit(0);
}

fwrite(STDERR, "Unknown command: $cmd\n");
exit(1);
