# Manual enrolment (students who paid privately)

Admin > **Enrol a student** (or the **Enrol** button beside a student in Users & roles). Admins only; the student must already have an account.

1. Find the student by name, email or phone, then choose the course.
2. Choose how they paid:
   - **Paid in full**
   - **Installments**: 2 (60/40) or 3 (50/30/20), say how many are already paid; amounts and due dates can be edited.
   - **Part payment**: any amount now, balance due on a date you choose.
3. Change the agreed fee if needed (a reason is required), record the method, date received and reference, tick the confirmation.

The course opens at once, the student is notified (email too when RESEND_API_KEY is set), and the money appears in Payments and reports.
Unpaid balances follow the normal reminder and access-pause rules under Installments.

- **Later payments:** Installments > Record payment. Enter less than the amount due to record a part payment.
- **Mistakes:** Enrolled by admin > Reverse. The course closes and the payments are marked `voided` (not counted in revenue). Not possible after a certificate, a refund, or further money on the plan.
- **Blocked on purpose:** already enrolled, receipt waiting for approval (approve it in Payments), suspended account, free or coming-soon course, reused payment reference.
- Manual plans are allowed even where the course or price rules would not offer installments at checkout.
- Single courses only, not bundles.

Test: `node tests/manual-enrol.test.js`
