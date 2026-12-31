"""Writes fixtures/statistics.sqlite3 with made-up reading, in the layout of KOReader's statistics plugin."""
import pathlib
import sqlite3

path = pathlib.Path(__file__).parent / "fixtures" / "statistics.sqlite3"
path.unlink(missing_ok=True)
db = sqlite3.connect(path)
db.executescript("""
CREATE TABLE book (id integer PRIMARY KEY autoincrement, title text, authors text, notes integer, last_open integer,
  highlights integer, pages integer, series text, language text, md5 text, total_read_time integer, total_read_pages integer);
CREATE TABLE page_stat_data (id_book integer, page integer NOT NULL DEFAULT 0, start_time integer NOT NULL DEFAULT 0,
  duration integer NOT NULL DEFAULT 0, total_pages integer NOT NULL DEFAULT 0, UNIQUE (id_book, page, start_time),
  FOREIGN KEY(id_book) REFERENCES book(id));
INSERT INTO book (title, authors, pages) VALUES ('A Made-Up Book', 'Nobody', 300);
""")
START = 1767182400  # 2025-12-31 12:00 UTC
for day in range(400):
    # Two pages a day, a minute only together. Day 200 stays below it.
    for page in (1, 2):
        db.execute("INSERT INTO page_stat_data VALUES (1, ?, ?, ?, 300)", (page, START + day * 86400 + page * 60, 20 if day == 200 else 35))
db.commit()
db.execute("VACUUM")
db.close()
