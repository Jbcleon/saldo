-- Los puntos de avance son opacos: algunos proveedores entregan una URL completa.
-- Se conserva un límite explícito sin interpretar ni recortar el contenido.
alter table public.sync_results drop constraint sync_results_cursor_check;
alter table public.sync_results add constraint sync_results_cursor_check
  check (char_length(cursor) between 1 and 8192);
