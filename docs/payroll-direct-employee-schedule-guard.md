# Direct employee schedule guard

The payroll attendance worker accepts historical published shifts linked through payroll_employee_id after a casual worker becomes staff. The database guard must resolve this identity alongside user_id/local_user_id; the eligibility policy remains unchanged.

The 1 December workstation migration recreated the guard and removed that identity alternative, causing day2026-11-26 to remain error despite valid prior accruals. The follow-up migration replaces exactly one identity predicate in the current function, retaining workstation, owner review, complete-day, exact-time and duplicate-count guards. It refuses an unknown function shape and is idempotent after the verified live patch.

Validation: behavioral local SQL test covers the real trigger and negative cases; live READ ONLY predicate evaluation and rollback DDL compilation preceded the guarded production patch. Only the failed source-day queue row was restored; no whole payroll cron, direct financial write, bonus debit, stock act or payment was invoked.
