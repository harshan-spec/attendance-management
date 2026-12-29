begin;

alter table public.student_profiles
  add column if not exists batch_number smallint check (batch_number in (1, 2));

create or replace function public.create_attendly_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  academic_profile jsonb := new.raw_user_meta_data -> 'academic_profile';
  phone_number text := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'phone_number', '')), '');
begin
  insert into public.student_profiles (
    id, full_name, phone_number, roll_number, batch_number, department, department_code, section, section_code,
    study_year, semester, academic_year, academic_year_code, college_timetable_url
  ) values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), ''),
    phone_number,
    new.raw_user_meta_data ->> 'roll_number',
    (new.raw_user_meta_data ->> 'batch_number')::smallint,
    academic_profile ->> 'department',
    academic_profile ->> 'departmentCode',
    academic_profile ->> 'section',
    academic_profile ->> 'sectionCode',
    case when academic_profile ->> 'studyYear' ~ '^[1-4]$' then (academic_profile ->> 'studyYear')::smallint end,
    case when academic_profile ->> 'semester' ~ '^[1-8]$' then (academic_profile ->> 'semester')::smallint end,
    academic_profile ->> 'academicYear',
    academic_profile ->> 'academicYearCode',
    academic_profile ->> 'collegeTimetableUrl'
  )
  on conflict (id) do update set
    full_name = excluded.full_name,
    phone_number = excluded.phone_number,
    roll_number = coalesce(excluded.roll_number, student_profiles.roll_number),
    batch_number = coalesce(excluded.batch_number, student_profiles.batch_number),
    department = excluded.department,
    department_code = excluded.department_code,
    section = excluded.section,
    section_code = excluded.section_code,
    study_year = excluded.study_year,
    semester = excluded.semester,
    academic_year = excluded.academic_year,
    academic_year_code = excluded.academic_year_code,
    college_timetable_url = excluded.college_timetable_url,
    updated_at = now();
  return new;
end;
$$;

revoke all on function public.create_attendly_profile() from public, anon, authenticated;

commit;
