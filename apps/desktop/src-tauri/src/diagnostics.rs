use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    webview_working_set_bytes: Option<u64>,
    webview_processes: usize,
}

#[cfg(not(windows))]
pub fn memory() -> Memory {
    Memory {
        webview_working_set_bytes: None,
        webview_processes: 0,
    }
}

#[cfg(windows)]
pub fn memory() -> Memory {
    use std::collections::HashSet;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::{Diagnostics::ToolHelp::*, ProcessStatus::*, Threading::*},
    };
    let mut total = 0;
    let mut count = 0;
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Memory {
                webview_working_set_bytes: None,
                webview_processes: 0,
            };
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut processes = Vec::new();
        let mut ok = Process32FirstW(snapshot, &mut entry);
        while ok != 0 {
            let length = entry
                .szExeFile
                .iter()
                .position(|ch| *ch == 0)
                .unwrap_or(entry.szExeFile.len());
            processes.push((
                entry.th32ProcessID,
                entry.th32ParentProcessID,
                String::from_utf16_lossy(&entry.szExeFile[..length]),
            ));
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        let mut descendants = HashSet::from([std::process::id()]);
        loop {
            let before = descendants.len();
            for (id, parent, _) in &processes {
                if descendants.contains(parent) {
                    descendants.insert(*id);
                }
            }
            if descendants.len() == before {
                break;
            }
        }
        for (id, _, name) in processes {
            if !descendants.contains(&id) || !name.eq_ignore_ascii_case("msedgewebview2.exe") {
                continue;
            }
            let process = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, id);
            if process.is_null() {
                continue;
            }
            let mut counters: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
            counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            if GetProcessMemoryInfo(process, &mut counters, counters.cb) != 0 {
                total += counters.WorkingSetSize as u64;
                count += 1;
            }
            CloseHandle(process);
        }
    }
    Memory {
        webview_working_set_bytes: (count > 0).then_some(total),
        webview_processes: count,
    }
}
