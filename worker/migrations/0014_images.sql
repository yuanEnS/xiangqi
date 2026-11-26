-- 会员等级：0 普通账号、1 初级会员（一篇最多 1 张图）、2 高级会员（最多 9 张）。园主不看这一列，自动是高级会员。
ALTER TABLE users ADD COLUMN member INTEGER NOT NULL DEFAULT 0;

-- 生活园上传的图片，文件在 R2。kind/ref_id：用到它的文章（post）或园地条目（item），没用上时为空，
-- orphan_at 记下从什么时候没用上，定时任务删掉放了一天以上的。
CREATE TABLE images (
  key TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  kind TEXT,
  ref_id INTEGER,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  orphan_at INTEGER
);
CREATE INDEX images_ref ON images (kind, ref_id);
CREATE INDEX images_orphan ON images (orphan_at);
CREATE INDEX images_user ON images (user_id);
