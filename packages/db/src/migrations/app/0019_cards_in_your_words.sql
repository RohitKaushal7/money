CREATE TABLE `banks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`credit_limit` real,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `banks_name_idx` ON `banks` (lower("name"));--> statement-breakpoint
ALTER TABLE `cards` ADD `bank_id` integer;--> statement-breakpoint
ALTER TABLE `cards` ADD `last4` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `why` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `verdict` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `usage` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `uses` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `cards` ADD `notes` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `own_limit` real;--> statement-breakpoint
ALTER TABLE `cards` ADD `bill_day` integer;--> statement-breakpoint
ALTER TABLE `cards` ADD `due_day` integer;--> statement-breakpoint
ALTER TABLE `cards` ADD `opened` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `fee_waiver` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `fee_expense_id` integer;--> statement-breakpoint
ALTER TABLE `cards` ADD `closed_on` text;--> statement-breakpoint
ALTER TABLE `recurring_expenses` ADD `paid_card_id` integer;--> statement-breakpoint
-- What the old card tables say becomes each card's notes, under short headings. The tables stay for one release.
WITH facts(card_id, ord, line) AS (
	SELECT id, 1, 'Issuer: ' || issuer FROM cards WHERE issuer <> ''
	UNION ALL SELECT id, 2, 'Network: ' || network FROM cards WHERE network <> ''
	UNION ALL SELECT id, 3, 'Variant: ' || variant FROM cards WHERE variant <> ''
	UNION ALL SELECT id, 4, 'Tier: ' || tier FROM cards WHERE tier <> ''
	UNION ALL SELECT id, 5, 'Lifetime free' FROM cards WHERE is_ltf = 1
	UNION ALL SELECT id, 6, 'List fee: ' || annual_fee || ' a year' FROM cards WHERE annual_fee IS NOT NULL
	UNION ALL SELECT id, 7, 'Joining fee: ' || joining_fee FROM cards WHERE joining_fee IS NOT NULL
	UNION ALL SELECT id, 8, 'Fee waiver: ' || fee_waiver_condition FROM cards WHERE fee_waiver_condition <> ''
	UNION ALL SELECT id, 9, 'Fee waiver spend: ' || fee_waiver_spend FROM cards WHERE fee_waiver_spend IS NOT NULL
	UNION ALL SELECT id, 10, 'Forex markup: ' || coalesce(nullif(forex_markup_text, ''), forex_markup) FROM cards WHERE coalesce(nullif(forex_markup_text, ''), forex_markup) IS NOT NULL
	UNION ALL SELECT id, 11, 'Terms effective: ' || terms_effective FROM cards WHERE terms_effective <> ''
	UNION ALL SELECT id, 12, 'Last checked: ' || last_updated FROM cards WHERE last_updated <> ''
	UNION ALL SELECT id, 13, 'Confidence: ' || confidence FROM cards WHERE confidence <> ''
), extras(card_id, ord, title, body) AS (
	SELECT card_id, 2, 'Best for', best_for FROM card_extras
	UNION ALL SELECT card_id, 3, 'Avoid for', avoid_for FROM card_extras
	UNION ALL SELECT card_id, 4, 'Watch out', gotchas FROM card_extras
	UNION ALL SELECT card_id, 6, 'Earns nothing on', exclusions FROM card_extras
	UNION ALL SELECT card_id, 7, 'Milestones', milestones FROM card_extras
	UNION ALL SELECT card_id, 8, 'Lounge', lounge FROM card_extras
	UNION ALL SELECT card_id, 9, 'Redeeming', redemption FROM card_extras
	UNION ALL SELECT card_id, 11, 'Sources', sources FROM card_extras
), lines(card_id, ord, title, n, line) AS (
	SELECT card_id, 1, 'Facts', ord, line FROM facts
	UNION ALL
	SELECT x.card_id, x.ord, x.title, e.id,
		CASE WHEN typeof(e.key) = 'text' THEN e.key || ': ' ELSE '' END
		|| CASE WHEN e.type IN ('object', 'array')
			THEN (SELECT group_concat(CASE WHEN typeof(t.key) = 'text' THEN t.key || ': ' ELSE '' END
					|| CASE t.type WHEN 'true' THEN 'yes' WHEN 'false' THEN 'no' ELSE t.atom END, ', ')
				FROM json_tree(e.value) t WHERE t.atom IS NOT NULL)
			ELSE e.atom END
	FROM extras x, json_each(x.body) e WHERE x.body IS NOT NULL AND e.type <> 'null'
	UNION ALL
	SELECT card_id, 5, 'Reward rules', id,
		CASE WHEN is_base = 1 THEN 'everything else' ELSE category END || ': '
		|| CASE WHEN is_exclusion = 1 THEN 'nothing' ELSE coalesce(nullif(rate_text, ''), round(rate * 100, 2) || '%', 'rate not noted') END
		|| CASE WHEN is_exclusion = 1 AND rate_text <> '' THEN ' · ' || rate_text ELSE '' END
		|| coalesce(' · cap ' || coalesce(nullif(cap_text, ''), cap), '')
		|| coalesce(' · ' || nullif(condition, ''), '')
		|| coalesce(' · ' || nullif(reward_type, ''), '')
		|| coalesce(' · in ' || nullif(reward_currency, ''), '')
		|| coalesce(' · point worth ' || point_value, '')
		|| coalesce(' · ' || nullif(notes, ''), '')
	FROM card_reward_rules
	UNION ALL
	SELECT card_id, 10, 'Used for', rowid, purpose || coalesce(': ' || nullif(note, ''), '') FROM card_assignments
), sections(card_id, ord, txt) AS (
	SELECT card_id, ord, title || char(10) || group_concat('- ' || line, char(10))
	FROM (SELECT * FROM lines WHERE line IS NOT NULL ORDER BY card_id, ord, n) GROUP BY card_id, ord
)
UPDATE cards SET notes = (
	SELECT group_concat(txt, char(10) || char(10)) FROM (SELECT txt FROM sections s WHERE s.card_id = cards.id ORDER BY ord)
);--> statement-breakpoint
-- After the notes, which quote the old list fee and waiver: a lifetime-free card costs nothing.
UPDATE cards SET
	opened = CAST(vintage_year AS text),
	fee_waiver = CASE WHEN is_ltf = 1 THEN NULL ELSE nullif(substr(fee_waiver_condition, 1, 160), '') END,
	annual_fee = CASE WHEN is_ltf = 1 THEN 0 ELSE annual_fee END,
	usage = CASE WHEN status = 'dormant' THEN 'unused' END,
	closed_on = CASE WHEN status = 'closed' THEN date(updated_at / 1000, 'unixepoch', '+330 minutes') END;--> statement-breakpoint
-- A purpose the owner gave a card is their own pick for it.
UPDATE cards SET uses = (
	SELECT json_group_array(json_patch('{}', json_object('words', json_array(lower(substr(trim(purpose), 1, 40))), 'kind', 'good', 'condition', nullif(substr(note, 1, 160), ''), 'starred', json('true'))))
	FROM card_assignments a WHERE a.card_id = cards.id
) WHERE id IN (SELECT card_id FROM card_assignments);--> statement-breakpoint
-- An expense whose text is a card's name now points at the card.
UPDATE recurring_expenses SET paid_card_id = (SELECT c.id FROM cards c WHERE lower(c.name) = lower(trim(paid_with)))
	WHERE lower(trim(paid_with)) IN (SELECT lower(name) FROM cards);--> statement-breakpoint
UPDATE recurring_expenses SET paid_with = NULL WHERE paid_card_id IS NOT NULL;
