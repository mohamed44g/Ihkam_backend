import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { AuthService } from '../dist/auth/auth.service.js';
import { DatabaseService } from '../dist/database/database.service.js';
import { ServiceRequestsService } from '../dist/service-requests/service-requests.service.js';
import { ServicesService } from '../dist/services/services.service.js';

const scrypt = promisify(scryptCallback);
const database = new DatabaseService();
const auth = new AuthService(database);
const services = new ServicesService(database);
const requests = new ServiceRequestsService(database);

const account = {
  name: 'عميل اختبار إحكام',
  email: 'test.customer@ihkam.com.sa',
  phone: '+966500009999',
  password: 'EhkamTest@2026',
};

const hashPassword = async (password) => {
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64);
  return `${salt}:${key.toString('hex')}`;
};

const runId = `QA-${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}`;
const created = [];

try {
  const passwordHash = await hashPassword(account.password);
  const accountResult = await database.query(`
    INSERT INTO users (name, email, phone, password_hash, role, is_verified, verified_at, is_active)
    VALUES ($1, $2, $3, $4, 'client', TRUE, now(), TRUE)
    ON CONFLICT (email) DO UPDATE SET
      name = EXCLUDED.name,
      phone = EXCLUDED.phone,
      password_hash = EXCLUDED.password_hash,
      role = 'client',
      is_verified = TRUE,
      verified_at = COALESCE(users.verified_at, now()),
      is_active = TRUE
    RETURNING id::text
  `, [account.name, account.email, account.phone, passwordHash]);
  const userId = accountResult.rows[0]?.id;
  if (!userId) throw new Error('Could not create the test account.');

  const catalogue = (await services.findAll()).data;
  if (catalogue.length !== 9) throw new Error(`Expected exactly 9 active services, found ${catalogue.length}.`);

  let scenarioIndex = 0;
  for (const service of catalogue) {
    const scenarios = [];
    if (service.requiresAppointment) {
      for (const option of service.options) {
        scenarios.push({ optionId: Number(option.id), duration: option.durationMinutes ?? 30, packageLabel: option.label });
      }
      for (const duration of [30, 60]) {
        if (!scenarios.some((scenario) => scenario.duration === duration)) scenarios.push({ optionId: undefined, duration, packageLabel: `${duration} دقيقة` });
      }
    } else if (service.options.length) {
      for (const option of service.options) scenarios.push({ optionId: Number(option.id), duration: undefined, packageLabel: option.label });
    } else {
      scenarios.push({ optionId: undefined, duration: undefined, packageLabel: 'الخدمة الأساسية' });
    }

    for (const scenario of scenarios) {
      const clientType = scenarioIndex % 2 === 0 ? 'individual' : 'company';
      const appointmentAt = scenario.duration
        ? new Date(Date.now() + (7 * 24 + scenarioIndex * 3) * 60 * 60 * 1000).toISOString()
        : undefined;
      const result = await requests.create({
        serviceId: Number(service.id),
        serviceOptionId: scenario.optionId,
        clientType,
        organizationName: clientType === 'company' ? 'منشأة اختبار إحكام' : undefined,
        clientName: account.name,
        clientPhone: account.phone,
        clientEmail: account.email,
        subjectTitle: `${runId} — ${service.title} — ${scenario.packageLabel}`,
        subjectDescription: `طلب اختبار تكاملي للخدمة «${service.title}» وباقة «${scenario.packageLabel}». هذا السجل مقصود أن يبقى في قاعدة البيانات.`,
        conflictParties: [`طرف اختبار ${runId}`, 'شركة اختبار افتراضية'],
        preferredAppointmentAt: appointmentAt,
        consultationDurationMinutes: scenario.duration,
        termsVersion: '2026-11',
        cancellationPolicyVersion: '2026-11',
        privacyPolicyVersion: '2026-11',
        dataAccuracyAccepted: true,
        scopeAndPricingAccepted: true,
      }, { id: userId, email: account.email });
      created.push({
        requestNumber: result.data.requestNumber,
        serviceId: service.id,
        serviceTitle: service.title,
        packageLabel: scenario.packageLabel,
        duration: scenario.duration ?? null,
        clientType,
      });
      scenarioIndex += 1;
    }
  }

  const requestNumbers = created.map((item) => item.requestNumber);
  const verification = await database.query(`
    SELECT
      count(*)::int AS "requestCount",
      count(DISTINCT service_id)::int AS "serviceCount",
      count(*) FILTER (WHERE user_id = $2)::int AS "linkedToAccount",
      count(*) FILTER (WHERE service_title_snapshot = s.title)::int AS "validTitleSnapshots",
      count(*) FILTER (WHERE terms_accepted_at IS NOT NULL AND privacy_policy_accepted_at IS NOT NULL AND cancellation_policy_accepted_at IS NOT NULL)::int AS "validConsents"
    FROM service_requests sr
    JOIN services s ON s.id = sr.service_id
    WHERE sr.request_number = ANY($1::text[])
  `, [requestNumbers, userId]);

  const appointmentVerification = await database.query(`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE appointment_type = 'phone')::int AS phone,
      count(*) FILTER (WHERE appointment_type = 'video')::int AS video,
      count(*) FILTER (WHERE appointment_type = 'in_person')::int AS "inPerson",
      count(DISTINCT sr.consultation_duration_minutes)::int AS "durationKinds"
    FROM appointments a
    JOIN service_requests sr ON sr.id = a.service_request_id
    WHERE sr.request_number = ANY($1::text[])
  `, [requestNumbers]);

  const row = verification.rows[0];
  if (row.requestCount !== created.length || row.serviceCount !== 9 || row.linkedToAccount !== created.length || row.validTitleSnapshots !== created.length || row.validConsents !== created.length) {
    throw new Error(`Request verification failed: ${JSON.stringify(row)}.`);
  }
  const appointments = appointmentVerification.rows[0];
  if (appointments.phone < 2 || appointments.video < 2 || appointments.inPerson < 2 || appointments.durationKinds !== 2) {
    throw new Error(`Appointment matrix verification failed: ${JSON.stringify(appointments)}.`);
  }

  const login = await auth.login({ identifier: account.email, password: account.password });
  const profile = await auth.profile(`Bearer ${login.data.accessToken}`);
  if (profile.data.user.email !== account.email) throw new Error('Test account login/profile verification failed.');

  console.log(JSON.stringify({
    result: 'passed', runId, account: { ...account, id: userId },
    totals: { requests: created.length, services: row.serviceCount, appointments: appointments.total, appointmentTypes: { phone: appointments.phone, video: appointments.video, inPerson: appointments.inPerson }, durationPackages: [30, 60] },
    requests: created,
  }, null, 2));
} finally {
  await database.onModuleDestroy();
}
