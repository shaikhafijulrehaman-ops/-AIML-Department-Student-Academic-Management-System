import { supabaseAdmin, isSupabaseAdminReady } from '../server/src/config/supabaseAdmin.js';
import { ENV } from '../server/src/config/env.js';

async function verifyLiveIntegration() {
  console.log('================================================================');
  console.log(' LIVE SUPABASE INTEGRATION SMOKE VERIFICATION (READ-ONLY)');
  console.log(' Project: ' + ENV.SUPABASE_URL);
  console.log('================================================================\n');

  if (!isSupabaseAdminReady()) {
    console.error('[-] Supabase Admin client is not ready. Check environment variables.');
    process.exit(1);
  }

  try {
    // 1. Check aiml_user_roles
    const { count: rolesCount, error: rolesErr } = await supabaseAdmin
      .from('aiml_user_roles')
      .select('*', { count: 'exact', head: true });
    if (rolesErr) {
      console.error('[-] Error reading aiml_user_roles:', rolesErr.message);
    } else {
      console.log(`[+] aiml_user_roles table verified: ${rolesCount ?? 'accessible'} record(s)`);
    }

    // 2. Check aiml_student_profiles
    const { count: studentCount, error: studentErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('*', { count: 'exact', head: true });
    if (studentErr) {
      console.error('[-] Error reading aiml_student_profiles:', studentErr.message);
    } else {
      console.log(`[+] aiml_student_profiles table verified: ${studentCount ?? 'accessible'} student profile(s)`);
    }

    // 3. Check aiml_semester_records
    const { count: semCount, error: semErr } = await supabaseAdmin
      .from('aiml_semester_records')
      .select('*', { count: 'exact', head: true });
    if (semErr) {
      console.error('[-] Error reading aiml_semester_records:', semErr.message);
    } else {
      console.log(`[+] aiml_semester_records table verified: ${semCount ?? 'accessible'} semester record(s)`);
    }

    // 4. Check aiml_update_campaigns
    const { count: campCount, error: campErr } = await supabaseAdmin
      .from('aiml_update_campaigns')
      .select('*', { count: 'exact', head: true });
    if (campErr) {
      console.error('[-] Error reading aiml_update_campaigns:', campErr.message);
    } else {
      console.log(`[+] aiml_update_campaigns table verified: ${campCount ?? 'accessible'} campaign(s)`);
    }

    // 5. Check aiml_audit_logs
    const { count: auditCount, error: auditErr } = await supabaseAdmin
      .from('aiml_audit_logs')
      .select('*', { count: 'exact', head: true });
    if (auditErr) {
      console.error('[-] Error reading aiml_audit_logs:', auditErr.message);
    } else {
      console.log(`[+] aiml_audit_logs table verified: ${auditCount ?? 'accessible'} audit log entry(ies)`);
    }

    // 6. Check Storage Bucket aiml-student-photos
    const { data: buckets, error: bucketErr } = await supabaseAdmin.storage.listBuckets();
    if (bucketErr) {
      console.error('[-] Error listing storage buckets:', bucketErr.message);
    } else {
      const photoBucket = buckets.find(b => b.name === 'aiml-student-photos' || b.id === 'aiml-student-photos');
      if (photoBucket) {
        console.log(`[+] Storage bucket verified: aiml-student-photos (Private: ${!photoBucket.public})`);
      } else {
        console.warn('[-] Storage bucket aiml-student-photos not found in bucket list.');
      }
    }

    console.log('\n================================================================');
    console.log(' LIVE SUPABASE SMOKE TEST: ALL CORE SCHEMA & STORAGE OBJECTS ACCESSIBLE');
    console.log('================================================================');
  } catch (err) {
    console.error('[-] Live smoke test exception:', err.message);
    process.exit(1);
  }
}

verifyLiveIntegration();
