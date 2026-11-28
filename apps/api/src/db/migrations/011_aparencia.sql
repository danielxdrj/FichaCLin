-- 011 — Aparência pessoal (modo, paleta e posição do menu).
--
-- É preferência de CADA USUÁRIO: segue a pessoa em qualquer computador e não muda nada para o restante da
-- equipe (num computador compartilhado da recepção, cada pessoa vê a própria escolha).
-- Não confundir com a identidade do consultório (clinics.accent_color e clinic_branding), que o proprietário
-- define para todos, nem com os recursos do plano (feature_overrides).
-- Os valores aceitos são validados pela API (domain/appearance.ts); aqui só o formato.
ALTER TABLE users ADD COLUMN appearance jsonb
  CHECK (appearance IS NULL OR jsonb_typeof(appearance) = 'object');
