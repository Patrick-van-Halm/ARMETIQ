use crate::{checked, context};
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{ERROR_SUCCESS, LocalFree},
    Security::{
        Authorization::{
            BuildTrusteeWithSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            EXPLICIT_ACCESS_W, GRANT_ACCESS, GetSecurityInfo, SE_FILE_OBJECT, SetEntriesInAclW,
        },
        CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, GetSecurityDescriptorSacl,
        InitializeSecurityDescriptor, LABEL_SECURITY_INFORMATION, OBJECT_INHERIT_ACE, PSID,
        SECURITY_DESCRIPTOR, SetKernelObjectSecurity, SetSecurityDescriptorDacl,
        SetSecurityDescriptorSacl,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_EXECUTE,
        FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES, GetFileInformationByHandle,
        READ_CONTROL, WRITE_DAC, WRITE_OWNER,
    },
};

pub(crate) fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn plain_path(path: &Path) -> io::Result<PathBuf> {
    let mut components = path.components();
    if !matches!(components.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || components.next() != Some(Component::RootDir)
        || components.any(|part| match part {
            Component::Normal(name) => {
                matches!(name.encode_wide().last(), Some(0x20 | 0x2e))
                    || name
                        .encode_wide()
                        .any(|c| matches!(c, 0 | 0x3a | 0x2a | 0x3f))
            }
            _ => true,
        })
    {
        return Err(invalid(
            "paths must be absolute local drive paths without ambiguous components",
        ));
    }
    let mut canonical = PathBuf::new();
    for component in path.components() {
        canonical.push(component);
        if matches!(component, Component::Normal(_) | Component::RootDir) {
            let metadata = fs::symlink_metadata(&canonical)?;
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(invalid("reparse points are not allowed"));
            }
        }
    }
    fs::canonicalize(canonical)
}

fn attempt_root(root: &Path) -> io::Result<PathBuf> {
    let root = context(plain_path(root), "attempt root")?;
    if root.parent().is_none() || !root.is_dir() {
        return Err(invalid(
            "attempt root must be a private directory below the drive root",
        ));
    }
    Ok(root)
}

pub(crate) fn paths(
    root: &Path,
    program: &Path,
    cwd: &Path,
) -> io::Result<(PathBuf, PathBuf, PathBuf)> {
    let root = attempt_root(root)?;
    let cwd = context(plain_path(cwd), "working directory")?;
    let program = context(plain_path(program), "executable")?;
    if !cwd.starts_with(&root) || !cwd.is_dir() || !program.starts_with(&root) || !program.is_file()
    {
        return Err(invalid(
            "working directory and executable must be inside the attempt root",
        ));
    }
    Ok((root, program, cwd))
}

struct Local(*mut std::ffi::c_void);
impl Drop for Local {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { LocalFree(self.0) };
        }
    }
}

fn win_error(code: u32) -> io::Result<()> {
    if code == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}

pub(crate) fn validate_tree(root: &Path) -> io::Result<()> {
    let root = attempt_root(root)?;
    walk_tree(&root, FILE_READ_ATTRIBUTES, |_, _| Ok(()))
}

fn walk_tree(
    root: &Path,
    access: u32,
    mut visit: impl FnMut(&File, bool) -> io::Result<()>,
) -> io::Result<()> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(path) = pending.pop() {
        let file = OpenOptions::new()
            .access_mode(access)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { checked(GetFileInformationByHandle(file.as_raw_handle(), &mut info))? };
        let directory = info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (!directory && info.nNumberOfLinks != 1)
        {
            return Err(invalid(
                "attempt contains a reparse point or a multiply linked file",
            ));
        }
        visit(&file, directory)?;
        if directory {
            for entry in fs::read_dir(path)? {
                pending.push(entry?.path());
            }
        }
    }
    Ok(())
}

pub(crate) fn grant_tree(root: &Path, sid: PSID) -> io::Result<()> {
    let mut label = Local(null_mut());
    let mut present = 0;
    let mut defaulted = 0;
    let mut sacl = null_mut();
    unsafe {
        checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(OsStr::new("S:(ML;OICI;NW;;;LW)")).as_ptr(),
            1,
            &mut label.0,
            null_mut(),
        ))?;
        checked(GetSecurityDescriptorSacl(
            label.0,
            &mut present,
            &mut sacl,
            &mut defaulted,
        ))?;
    }
    context(
        walk_tree(
            root,
            READ_CONTROL | WRITE_DAC | WRITE_OWNER,
            |file, directory| grant_entry(file, directory, sid, sacl),
        ),
        "grant attempt access",
    )
}

fn grant_entry(
    file: &File,
    directory: bool,
    sid: PSID,
    sacl: *mut windows_sys::Win32::Security::ACL,
) -> io::Result<()> {
    let handle = file.as_raw_handle();
    let mut descriptor = Local(null_mut());
    let mut old_dacl = null_mut();
    let mut new_dacl = Local(null_mut());
    let mut ace = EXPLICIT_ACCESS_W {
        grfAccessPermissions: FILE_GENERIC_READ
            | FILE_GENERIC_WRITE
            | FILE_GENERIC_EXECUTE
            | DELETE,
        grfAccessMode: GRANT_ACCESS,
        grfInheritance: if directory {
            OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
        } else {
            0
        },
        ..Default::default()
    };
    let mut security = SECURITY_DESCRIPTOR::default();
    let security = std::ptr::from_mut(&mut security).cast();
    unsafe {
        win_error(GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut old_dacl,
            null_mut(),
            &mut descriptor.0,
        ))?;
        if old_dacl.is_null() {
            return Err(invalid("attempt entries must have a private DACL"));
        }
        BuildTrusteeWithSidW(&mut ace.Trustee, sid);
        let mut acl = null_mut();
        win_error(SetEntriesInAclW(1, &ace, old_dacl, &mut acl))?;
        new_dacl.0 = acl.cast();
        checked(InitializeSecurityDescriptor(security, 1))?;
        checked(SetSecurityDescriptorDacl(security, 1, acl, 0))?;
        checked(SetSecurityDescriptorSacl(security, 1, sacl, 0))?;
        // Unlike SetSecurityInfo, this changes only the opened object; Windows does not walk descendants.
        checked(SetKernelObjectSecurity(
            handle,
            DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION,
            security,
        ))?;
    }
    Ok(())
}
