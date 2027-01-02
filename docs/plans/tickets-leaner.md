# Plan: leaner Tasks / Work Orders

Status: step (a) built (items 1, 2, 3, 6, 7, plus the large day count). Step (b) (items 4 and 5,
On hold and Cancel) and the dashboard card are not built. The `mock-*.html` files are not committed.

## Problem
- The list loads only the newest 100 tickets (`/api/facility/issues`, default limit). On 2 Jan 2027
  there were 221, so 4 open tickets (170 to 225 days old) were not in the list.
- A ticket can only be resolved or deleted, so anything not needed or waiting just ages.

## Changes
1. Every open ticket is always loaded. Closed history is paged separately; search covers both.
2. Default view is open tickets in three groups: due today and next few days; late by 30 days or
   less; then "Old" (more than 30 days late), closed by default with its count always showing.
   Oldest-first stays as a sort choice. Group by person stays as a choice.
3. Filters (including spend) and the activity feed move behind two buttons.
4. "Cancel" (reason) and "On hold" (reason and look-again date). Both can be reopened.
5. From 7 days past target the ticket asks: done, new date, on hold or cancel.

6. A Team filter by the assignee's role, with counts, always visible: IT (IT manager and technician),
   Office admin, Floor managers, Management (admin and manager), Unclaimed. The counts and groups
   below follow it. Today the page filters only by one person (ticket type only on the activity feed).

7. Visibility at the top: clickable counts for Raised today, High priority, Due today, Past target,
   Unclaimed and Reopened. Order of sections: Raised today (all of them, open or finished), Urgent
   (high and critical), Due today and next few days, Recently late, then Old (closed, but its label
   says how many are high priority). A ticket appears in one section only. Priority shows on each row.

## Nothing removed
Add task and work order, complaints tab, search, all filters, activity, closed history, grouping by
person and the ticket page stay.

## To settle before building
- Who may cancel (proposed: admin, manager, IT manager) and who may put on hold (proposed: owner too).
- "New date" uses the existing extension and its per-ticket limit. What happens once the limit is used up?
- On hold stops the overdue reminders and the KPI clock until the look-again date.

## Build
Two steps: (a) items 1 to 3, no database change; (b) items 4 and 5, which need a migration for the
two new states and changes to reminders, KPI and dashboard counts.

## Admin dashboard card (`mock-tickets-dashboard-card.html`)
A small card under "Leads by day", with a date picker: raised, finished, due now or soon, recently
late, old; and a row per team with open, finished, recently late, old and not touched that day. Same
groups and teams as the ticket screen. Each number opens the ticket screen filtered to it. For a past
date, "open" and "late" are as at the end of that day. This replaces the larger card in
`work-orders-by-day.md`.
