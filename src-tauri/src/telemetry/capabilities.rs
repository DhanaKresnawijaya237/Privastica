#[cfg(windows)]
pub fn is_elevated() -> bool {
    use windows::Win32::{
        Foundation::{CloseHandle, HANDLE},
        Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };

    let mut token = HANDLE::default();
    let mut elevation = TOKEN_ELEVATION::default();
    let mut size = 0;
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let result = GetTokenInformation(
            token,
            TokenElevation,
            Some((&raw mut elevation).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut size,
        );
        let _ = CloseHandle(token);
        result.is_ok() && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
pub fn is_elevated() -> bool {
    false
}

#[cfg(windows)]
fn is_performance_log_user() -> bool {
    use windows::{
        Win32::Security::{
            CheckTokenMembership, CreateWellKnownSid, PSID, SECURITY_MAX_SID_SIZE,
            WinBuiltinPerfLoggingUsersSid,
        },
        core::BOOL,
    };

    let mut buffer = [0u32; SECURITY_MAX_SID_SIZE as usize / size_of::<u32>()];
    let sid = PSID(buffer.as_mut_ptr().cast());
    let mut size = SECURITY_MAX_SID_SIZE;
    let mut member = BOOL::default();
    unsafe {
        CreateWellKnownSid(WinBuiltinPerfLoggingUsersSid, None, Some(sid), &mut size).is_ok()
            && CheckTokenMembership(None, sid, &mut member).is_ok()
            && member.as_bool()
    }
}

pub fn can_capture_etw() -> bool {
    #[cfg(windows)]
    return is_elevated() || is_performance_log_user();

    #[cfg(not(windows))]
    false
}

#[cfg(windows)]
pub(super) fn pawn_io_installed() -> bool {
    use windows::{
        Win32::{
            Foundation::ERROR_ACCESS_DENIED,
            System::Services::{
                CloseServiceHandle, OpenSCManagerW, OpenServiceW, SC_MANAGER_CONNECT,
                SERVICE_QUERY_STATUS,
            },
        },
        core::{PCWSTR, w},
    };

    unsafe {
        let Ok(manager) = OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) else {
            return false;
        };
        let service = OpenServiceW(manager, w!("PawnIO"), SERVICE_QUERY_STATUS);
        let _ = CloseServiceHandle(manager);
        match service {
            Ok(service) => {
                let _ = CloseServiceHandle(service);
                true
            }
            Err(error) => error.code() == ERROR_ACCESS_DENIED.to_hresult(),
        }
    }
}

#[cfg(not(windows))]
pub(super) fn pawn_io_installed() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elevation_implies_etw_access() {
        assert!(!is_elevated() || can_capture_etw());
    }
}
