-- Starter rules for SQL Server, Oracle, MySQL, MongoDB and Snowflake. Change or switch them off in Hex › Alert rules.
INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, engine, note) VALUES
  ('Transaction log nearly full', 'log_used_pct', '>', 90, 300, 'critical', 'sqlserver', 'The transaction log is over 90% full. Check log backups and long transactions.'),
  ('No recent full backup', 'backup_full_age_sec', '>', 93600, 0, 'warning', 'sqlserver', 'No full or differential backup in the last 26 hours.'),
  ('Log backups behind', 'backup_log_age_sec', '>', 3600, 0, 'warning', 'sqlserver', 'No log backup in the last hour: point-in-time recovery is at risk.'),
  ('Page life expectancy low', 'page_life_sec', '<', 300, 900, 'warning', 'sqlserver', 'Pages stay in memory under 5 minutes: the server is short of memory.'),
  ('CPU high (Azure SQL)', 'cpu_pct', '>', 90, 600, 'warning', 'sqlserver', 'CPU over 90% of the service tier for 10 minutes.'),
  ('Tablespace nearly full', 'tablespace_used_pct', '>', 90, 300, 'warning', 'oracle', 'A tablespace is over 90% full, counting how far it can autoextend.'),
  ('Tablespace full', 'tablespace_used_pct', '>', 97, 60, 'critical', 'oracle', 'A tablespace is about to run out of space.'),
  ('No recent RMAN backup', 'backup_full_age_sec', '>', 93600, 0, 'warning', 'oracle', 'No full or incremental RMAN backup in the last 26 hours.'),
  ('Archived logs not backed up', 'backup_log_age_sec', '>', 14400, 0, 'warning', 'oracle', 'No archived-log backup in the last 4 hours.'),
  ('Many temp tables on disk', 'tmp_disk_tables_per_sec', '>', 20, 900, 'info', 'mysql', 'Internal temporary tables keep spilling to disk.'),
  ('Slow queries', 'slow_queries', '>', 50, 600, 'info', 'mysql', 'Over 50 queries an interval took longer than long_query_time.'),
  ('Cache nearly full', 'cache_used_pct', '>', 95, 900, 'warning', 'mongodb', 'The WiredTiger cache has been over 95% full for 15 minutes.'),
  ('Queries queued', 'queued_queries', '>', 5, 300, 'warning', 'snowflake', 'Queries waiting for a warehouse for 5 minutes. Consider a larger size or more clusters.'),
  ('Failing queries', 'failed_queries', '>', 25, 0, 'info', 'snowflake', 'Over 25 queries failed since the last history read.');
