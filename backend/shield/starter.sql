INSERT INTO frameworks (id, name, description)
VALUES
  (
    'iso27001',
    'ISO 27001',
    'Information Security Management'
  ),
  (
    'gdpr',
    'GDPR',
    'Personal Data Protection and Privacy'
  ),
  (
    'soc2',
    'SOC 2',
    'Security and Trust Services'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO controls (id, name, description)
VALUES
  (
    'CTRL-001',
    'Information Security Policy',
    'Document and maintain security policies.'
  ),
  (
    'CTRL-002',
    'Access Control Management',
    'Restrict access based on user responsibilities.'
  ),
  (
    'CTRL-003',
    'Data Encryption',
    'Protect sensitive information using encryption.'
  ),
  (
    'CTRL-004',
    'Incident Response',
    'Maintain procedures for security incidents.'
  ),
  (
    'CTRL-005',
    'Audit Log Monitoring',
    'Record and review security-related activities.'
  ),
  (
    'CTRL-006',
    'Data Retention Policy',
    'Define appropriate retention and deletion practices.'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO control_frameworks
  (control_id, framework_id)
VALUES
  ('CTRL-001', 'iso27001'),
  ('CTRL-001', 'soc2'),
  ('CTRL-002', 'iso27001'),
  ('CTRL-002', 'gdpr'),
  ('CTRL-002', 'soc2'),
  ('CTRL-003', 'iso27001'),
  ('CTRL-003', 'gdpr'),
  ('CTRL-003', 'soc2'),
  ('CTRL-004', 'iso27001'),
  ('CTRL-004', 'gdpr'),
  ('CTRL-004', 'soc2'),
  ('CTRL-005', 'iso27001'),
  ('CTRL-005', 'soc2'),
  ('CTRL-006', 'gdpr'),
  ('CTRL-006', 'iso27001')
ON CONFLICT DO NOTHING;
