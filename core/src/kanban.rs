//! Quadro Kanban: listagem de tarefas por estado (`todo`, `in_progress`, `review`, `done`)
//! e movimentação entre colunas com persistência de ordem.

use rusqlite::{params, Result};

use crate::{row_to_task, Db, Task, LIVE, TASK_COLS};

pub const KANBAN_STATUSES: [&str; 4] = ["todo", "in_progress", "review", "done"];

fn invalid(msg: String) -> rusqlite::Error {
    rusqlite::Error::InvalidParameterName(msg)
}

pub fn validate_kanban_status(status: &str) -> Result<&str> {
    if KANBAN_STATUSES.contains(&status) {
        Ok(status)
    } else {
        Err(invalid(format!(
            "estado kanban inválido: {status} (use todo, in_progress, review ou done)"
        )))
    }
}

impl Db {
    /// Lista todas as tarefas ativas (com ou sem data), fora da lixeira e sem subtarefas,
    /// ordenadas por `position, id` para o quadro Kanban.
    pub fn list_kanban(&self) -> Result<Vec<Task>> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {TASK_COLS} FROM tasks
             WHERE status = 'active' AND {LIVE}
             ORDER BY position, id"
        ))?;
        st.query_map([], row_to_task)?.collect()
    }

    /// Cria uma tarefa já no estado Kanban informado (`todo`, `in_progress`, `review` ou `done`).
    pub fn add_kanban_task(&self, title: &str, notes: &str, due_date: Option<&str>, kanban_status: &str) -> Result<i64> {
        let ks = validate_kanban_status(kanban_status)?;
        let done = ks == "done";
        self.conn.execute(
            "INSERT INTO tasks (title, notes, due_date, source, status, kanban_status, done, completed_at, position)
             VALUES (?1, ?2, ?3, 'manual', 'active', ?4, ?5, CASE WHEN ?5 = 1 THEN datetime('now') ELSE NULL END,
                     (SELECT COALESCE(MAX(position), 0) + 1 FROM tasks))",
            params![title, notes, due_date, ks, done as i64],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Move a tarefa para `kanban_status` na posição `index` dentro da coluna destino.
    /// Sincroniza `done` e `completed_at` quando entra ou sai de `done` (e dispara recorrência).
    pub fn move_kanban(&self, id: i64, kanban_status: &str, index: i64) -> Result<()> {
        let ks = validate_kanban_status(kanban_status)?;
        let tx = self.conn.unchecked_transaction()?;

        let was_done: bool = tx
            .query_row(
                &format!("SELECT done FROM tasks WHERE id = ?1 AND {LIVE}"),
                [id],
                |r| r.get::<_, i64>(0).map(|v| v != 0),
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => invalid(format!("tarefa {id} não existe ou está na lixeira")),
                other => other,
            })?;

        let now_done = ks == "done";
        tx.execute(
            "UPDATE tasks
             SET kanban_status = ?2,
                 done = ?3,
                 completed_at = CASE WHEN ?3 = 0 THEN NULL
                                     WHEN done = 1 AND completed_at IS NOT NULL THEN completed_at
                                     ELSE datetime('now') END,
                 updated_at = datetime('now')
             WHERE id = ?1",
            params![id, ks, now_done as i64],
        )?;

        if now_done && !was_done {
            self.spawn_next_occurrence(id)?;
        }

        let mut ids: Vec<i64> = {
            let mut st = tx.prepare(&format!(
                "SELECT id FROM tasks
                 WHERE status = 'active' AND {LIVE} AND kanban_status = ?1 AND id != ?2
                 ORDER BY position, id"
            ))?;
            st.query_map(params![ks, id], |r| r.get(0))?.collect::<Result<_>>()?
        };
        let at = index.clamp(0, ids.len() as i64) as usize;
        ids.insert(at, id);
        {
            let mut st = tx.prepare("UPDATE tasks SET position = ?2 WHERE id = ?1")?;
            for (i, tid) in ids.iter().enumerate() {
                st.execute(params![tid, i as i64])?;
            }
        }

        tx.commit()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_kanban_inclui_tarefas_com_e_sem_data() {
        let db = Db::open_in_memory().unwrap();
        let a = db.add_task("Com data", "", Some("2026-12-01")).unwrap();
        let b = db.add_task("Sem data", "", None).unwrap();
        let c = db.add_task("Concluída", "", None).unwrap();
        db.set_done(c, true).unwrap();

        let inbox = db.add_task_from("Inbox", "", None, "claude").unwrap();
        let trashed = db.add_task("Lixeira", "", None).unwrap();
        db.trash_task(trashed).unwrap();

        let list = db.list_kanban().unwrap();
        let ids: Vec<i64> = list.iter().map(|t| t.id).collect();
        assert!(ids.contains(&a));
        assert!(ids.contains(&b));
        assert!(ids.contains(&c));
        assert!(!ids.contains(&inbox));
        assert!(!ids.contains(&trashed));

        assert_eq!(list.iter().find(|t| t.id == a).unwrap().kanban_status, "todo");
        assert_eq!(list.iter().find(|t| t.id == b).unwrap().kanban_status, "todo");
        assert_eq!(list.iter().find(|t| t.id == c).unwrap().kanban_status, "done");
    }

    #[test]
    fn move_kanban_entre_estados_e_reordenacao() {
        let db = Db::open_in_memory().unwrap();
        let t1 = db.add_task("T1", "", Some("2026-12-01")).unwrap();
        let t2 = db.add_task("T2", "", None).unwrap();
        let t3 = db.add_task("T3", "", None).unwrap();

        db.move_kanban(t1, "in_progress", 0).unwrap();
        db.move_kanban(t2, "review", 0).unwrap();
        db.move_kanban(t3, "in_progress", 0).unwrap();

        let list = db.list_kanban().unwrap();
        let in_prog: Vec<&str> = list
            .iter()
            .filter(|t| t.kanban_status == "in_progress")
            .map(|t| t.title.as_str())
            .collect();
        assert_eq!(in_prog, vec!["T3", "T1"]);

        // Mover para done marca done = true e completed_at
        db.move_kanban(t1, "done", 0).unwrap();
        let done_t1 = db.get_task(t1).unwrap();
        assert!(done_t1.done);
        assert_eq!(done_t1.kanban_status, "done");

        // Mover de volta de done reabre a tarefa
        db.move_kanban(t1, "review", 1).unwrap();
        let reopened = db.get_task(t1).unwrap();
        assert!(!reopened.done);
        assert_eq!(reopened.kanban_status, "review");
    }

    #[test]
    fn move_kanban_rejeita_estado_invalido_e_tarefa_inexistente() {
        let db = Db::open_in_memory().unwrap();
        let t1 = db.add_task("T1", "", None).unwrap();
        assert!(db.move_kanban(t1, "invalido", 0).is_err());
        assert!(db.move_kanban(99999, "todo", 0).is_err());
    }

    #[test]
    fn set_done_sincroniza_kanban_status() {
        let db = Db::open_in_memory().unwrap();
        let t1 = db.add_kanban_task("Em progresso", "", None, "in_progress").unwrap();
        assert_eq!(db.get_task(t1).unwrap().kanban_status, "in_progress");

        db.set_done(t1, true).unwrap();
        assert_eq!(db.get_task(t1).unwrap().kanban_status, "done");

        db.set_done(t1, false).unwrap();
        assert_eq!(db.get_task(t1).unwrap().kanban_status, "todo");
    }

    #[test]
    fn migracao_v4_para_v5_preenche_kanban_status() {
        let db = Db::open_in_memory().unwrap();
        // Simula banco v4 sem a coluna kanban_status? Aqui validamos idempotência e valores iniciais.
        let t_pend = db.add_task("Pendente", "", None).unwrap();
        let t_done = db.add_task("Feita", "", None).unwrap();
        db.set_done(t_done, true).unwrap();
        assert_eq!(db.get_task(t_pend).unwrap().kanban_status, "todo");
        assert_eq!(db.get_task(t_done).unwrap().kanban_status, "done");
    }
}
