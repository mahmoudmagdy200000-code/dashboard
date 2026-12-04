<?php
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

use Illuminate\Support\Str;
use Modules\Admin\Models\AsabUser;
use Modules\Admin\Models\AsabUserRole;
use Modules\Admin\Models\Plan;

$sysAdminPw = getenv('UAT_PASSWORD');
if (!is_string($sysAdminPw) || $sysAdminPw === '') {
    fwrite(STDERR, "UAT_PASSWORD environment variable is required\n");
    exit(1);
}

$sysAdmin = AsabUser::create([
    'name' => 'RC System Admin',
    'email' => 'rc-sysadmin@assab.test',
    'password' => $sysAdminPw,
    'status' => 'active',
]);
AsabUserRole::create([
    'user_id' => $sysAdmin->id,
    'role_key' => 'admin',
    'scope' => 'all',
]);

$plan = Plan::create([
    'code' => 'enterprise',
    'name_ar' => 'باقة إنتربرايز',
    'name_en' => 'Enterprise',
    'price_monthly' => 0,
    'price_annual' => 0,
    'max_brands' => 10,
    'max_restaurants' => 20,
    'max_branches' => 50,
    'max_users' => 100,
    'storage_gb' => null,
    'modules_included' => ['sales', 'expenses', 'purchases', 'inventory', 'custody', 'shifts'],
    'status' => 'active',
    'sort_order' => 1,
]);

echo "Seeded assab_rc_uat: sysAdmin={$sysAdmin->email}, plan={$plan->code}\n";
