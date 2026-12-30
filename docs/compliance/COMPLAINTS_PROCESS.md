# Data protection complaints process

**Status: Draft — requires legal review (H-23). Not legal advice.** Data (Use and Access) Act 2025; source: COMPLIANCE §2.5. Last updated 10 Nov 2026.

The 2025 Act requires a controller to give people a way to complain about how their personal data is used, to acknowledge a complaint within 30 days, and to respond without undue delay. The solicitor confirms the commencement date and wording.

## 1. How to complain

| Route | Detail |
|---|---|
| In the app | Me → Privacy and data → "Make a complaint about my data": a short form (what it is about, what happened; 10–2,000 characters). The person gets a reference (8 characters) and the acknowledgement date, and sees the complaint's status on Privacy and data (P5-01, C-314) |
| By email | [privacy@domain], shown in the Privacy Policy and the app |
| Through a shop | The shop passes it to the platform within 2 working days; if the complaint is about the shop's own use of data, the platform tells the person the shop is responsible and helps them reach it |

No account is needed to complain by email.

## 2. What happens

| Step | Deadline | Who |
|---|---|---|
| Log the complaint: date received, who, summary | Same working day | Support administrator |
| Acknowledge in writing, with a reference and what happens next | Within **30 days** of receipt; target 5 working days | Support administrator |
| Investigate: take appropriate steps, make enquiries, keep the person informed | Without undue delay | Named data protection contact |
| Tell the person the outcome and the reasons, and that they can complain to the ICO | Without undue delay; target 30 days from receipt | Named data protection contact |
| **A person in India:** the outcome, not only the acknowledgement | Within **one month** of receipt, as the Privacy Policy says ("If you are in India") | Named data protection contact |
| Record the outcome and any fix | When closed | Named data protection contact |

If the complaint is also a rights request (for example "delete my data"), it is handled under [DSAR_AND_ERASURE.md](DSAR_AND_ERASURE.md) with its one-month deadline, and the complaint is answered alongside it.

## 3. If the complaint reveals a breach

The incident process in the RUNBOOK applies: contain, assess, and where required notify the ICO within 72 hours and tell the people affected.

## 4. If the person is not satisfied

The outcome letter tells them they can complain to the Information Commissioner's Office, and how.

## 5. What the Privacy Policy must say

- How to complain to us (the routes above).
- That we acknowledge within 30 days and reply without undue delay.
- That the person can then go to the ICO.

## 6. Records

Complaint, correspondence, outcome and dates, kept 3 years after closure (proposed). In the app (P5-01): each complaint is a `data_complaints` row (what it is about, the text, received, acknowledgement due, acknowledged and closed with who did it); the retention job deletes it 3 years after it is closed, and an open one is never deleted. If the person's account is erased, the text is removed at once and the record stays pseudonymous (solicitor question in H-23). The correspondence itself stays in the support mailbox. The count of complaints is reviewed at each phase close until launch and monthly afterwards.

## 7. To build

Built in P5-01 (C-314): the in-app form, the customer's list of their complaints, and the admin queue (Customers → Data requests → Complaints, earliest acknowledgement due first, overdue marked) with each complaint's page ("Mark acknowledged", "Close"). The app sends no email: the written acknowledgement and the outcome come from the support administrator. Ops alerts: `complaint.received` on every new complaint (so it is logged the same working day) and a daily `complaint.ack_due` for open ones within 7 days of their acknowledgement date. Complaints by email or through a shop are still logged by hand.
