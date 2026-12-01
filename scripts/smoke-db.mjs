import { AuthService } from '../dist/auth/auth.service.js';
import { DatabaseService } from '../dist/database/database.service.js';
import { ServicesService } from '../dist/services/services.service.js';
import { AdminService } from '../dist/admin/admin.service.js';

const database = new DatabaseService();
const auth = new AuthService(database);
const services = new ServicesService(database);
const administration = new AdminService(database);

const checks = [];

try {
  const tables = await database.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name IN (
        'users', 'services', 'service_requests', 'appointments',
        'payments', 'payment_webhooks', 'otp_verifications', 'attachments',
        'auth_sessions', 'auth_security_events'
      )
  `);
  if (tables.rowCount !== 10) {
    throw new Error(`Expected 10 core tables, found ${tables.rowCount}.`);
  }
  checks.push('core schema');

  const adminTables = await database.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name IN ('admin_audit_logs', 'site_settings')
  `);
  if (adminTables.rowCount !== 2) throw new Error(`Expected 2 administration tables, found ${adminTables.rowCount}.`);
  checks.push('administration schema');

  const catalogue = await services.findAll();
  if (!Array.isArray(catalogue.data) || catalogue.data.length === 0) {
    throw new Error('Services catalogue is empty or malformed.');
  }
  await services.findOne(catalogue.data[0].slug);
  checks.push('service catalogue queries');

  const adminResult = await database.query(`
    SELECT
      id::text AS id,
      name,
      email::text AS email,
      phone,
      password_hash AS "passwordHash",
      role,
      is_active AS "isActive"
    FROM users
    WHERE role = 'admin'
    ORDER BY id
    LIMIT 1
  `);
  const admin = adminResult.rows[0];
  if (!admin) {
    throw new Error('No admin account exists for dashboard smoke testing.');
  }

  const token = await auth.createSessionForUser({ ...admin, isActive: true });
  const dashboard = await auth.adminDashboard(`Bearer ${token}`);
  if (!dashboard.data?.summary || !Array.isArray(dashboard.data.trend)) {
    throw new Error('Admin dashboard response is malformed.');
  }
  checks.push('admin dashboard queries');

  const administrationReads = await Promise.all([
    administration.overview(), administration.users(), administration.services(), administration.requests(),
    administration.appointments(), administration.payments(), administration.attachments(), administration.settings(), administration.auditLogs(),
  ]);
  if (administrationReads.some((response) => !Array.isArray(response.data) && typeof response.data !== 'object')) {
    throw new Error('One or more administration query responses are malformed.');
  }
  checks.push('all administration read queries');

  const rollbackSignal = new Error('ROLLBACK_ADMIN_WRITE_SMOKE');
  try {
    await database.transaction(async (client) => {
      const transactionalDatabase = {
        query: (text, values = []) => client.query(text, values),
        transaction: (callback) => callback(client),
      };
      const writer = new AdminService(transactionalDatabase);
      const actor = { ...admin, isActive: true };
      const marker = Date.now().toString(36);

      const createdUser = await writer.createUser(actor, {
        name: 'Smoke Test Admin', email: `smoke-${marker}@example.invalid`, password: 'Smoke-Test-Password-123', role: 'admin', isVerified: true,
      });
      await writer.updateUser(actor, createdUser.data.id, { role: 'staff', isActive: true });

      const createdService = await writer.createService(actor, {
        category: 'legal_review', title: 'خدمة اختبار مؤقتة', slug: `smoke-service-${marker}`,
        pricingType: 'fixed', basePrice: 100, isActive: false, sortOrder: 999,
      });
      await writer.updateService(actor, createdService.data.id, { basePrice: 125, title: 'خدمة اختبار مؤقتة محدثة' });
      const createdOption = await writer.createOption(actor, createdService.data.id, { label: 'باقة اختبار', durationMinutes: 30, price: 125 });
      await writer.updateOption(actor, createdOption.data.id, { price: 150, isActive: false });

      const request = (await client.query('SELECT * FROM service_requests ORDER BY id LIMIT 1')).rows[0];
      if (request) await writer.updateRequest(actor, String(request.id), { requestStatus: request.request_status, paymentStatus: request.payment_status, totalAmount: request.total_amount, adminNotes: request.admin_notes });
      const appointment = (await client.query('SELECT * FROM appointments ORDER BY id LIMIT 1')).rows[0];
      if (appointment) await writer.updateAppointment(actor, String(appointment.id), { status: appointment.status, startsAt: appointment.starts_at, endsAt: appointment.ends_at });
      const attachment = (await client.query('SELECT * FROM attachments ORDER BY id LIMIT 1')).rows[0];
      if (attachment) await writer.updateAttachment(actor, String(attachment.id), attachment.scan_status);
      const setting = (await client.query('SELECT key, value FROM site_settings ORDER BY key LIMIT 1')).rows[0];
      if (setting) await writer.updateSettings(actor, { [setting.key]: setting.value });

      throw rollbackSignal;
    });
  } catch (error) {
    if (error !== rollbackSignal) throw error;
  }
  checks.push('transactional administration write queries');

  const profile = await auth.profile(`Bearer ${token}`);
  if (!profile.data?.user || !Array.isArray(profile.data.requests)) {
    throw new Error('Profile response is malformed.');
  }
  checks.push('profile queries');

  await auth.logout(`Bearer ${token}`);
  try {
    await auth.profile(`Bearer ${token}`);
    throw new Error('Revoked smoke-test session still authenticated.');
  } catch (error) {
    if (error instanceof Error && error.message === 'Revoked smoke-test session still authenticated.') throw error;
  }
  checks.push('session revocation');

  console.log(`Database smoke test passed: ${checks.join(', ')}.`);
} finally {
  await database.onModuleDestroy();
}
