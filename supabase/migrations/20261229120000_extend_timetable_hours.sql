-- The undergraduate first-year and some third-year schedules include an eighth period.
alter table public.timetable_entries drop constraint if exists timetable_entries_hour_check;
alter table public.timetable_entries add constraint timetable_entries_hour_check check (hour between 1 and 8);
