-- El respaldo conserva las mismas tablas. La versión indica qué migraciones debe conocer la restauración.
do $backup_update$
declare
  snapshot regprocedure := to_regprocedure('backup_api.snapshot()');
  definition text;
  migration_role name := current_user;
begin
  if snapshot is null then return; end if;

  definition := pg_get_functiondef(snapshot);
  if position('''20261228030000_statement_corrections.sql''' in definition) = 0 then
    raise exception 'Revisar la versión del respaldo';
  end if;

  grant create on schema backup_api to saldo_backup_reader;
  execute 'set local role saldo_backup_reader';
  execute replace(definition,
    '''20261228030000_statement_corrections.sql''', '''20261228050000_expense_report_backup_version.sql''');
  execute format('set local role %I', migration_role);
  revoke create on schema backup_api from saldo_backup_reader;
end
$backup_update$;
