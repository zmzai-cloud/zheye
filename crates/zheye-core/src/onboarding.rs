use crate::error::Result;
use crate::prefs::{save_prefs, Guide, Prefs, RecentPage};
use crate::space::{add_existing_space, registry_path};
use std::{fs, path::Path};

/// An existing registry, including an intentionally emptied one, belongs to the user.
pub fn first_run(config: &Path, prefs: &mut Prefs) -> Result<()> {
    if registry_path(config).try_exists()? || prefs.guide.is_some() {
        return Ok(());
    }
    let folder = config.join("Spaces").join("杭州旅行示例");
    fs::create_dir_all(config.join("Spaces"))?;
    // Only populate a directory we created ourselves.
    fs::create_dir(&folder)?;
    fs::create_dir(folder.join("assets"))?;
    for (path, content) in [
        ("西湖的清晨.md", include_str!("hangzhou/morning.md")),
        ("湖畔半日路线.md", include_str!("hangzhou/route.md")),
        ("出行清单.md", include_str!("hangzhou/list.md")),
        (
            "assets/west-lake.svg",
            include_str!("hangzhou/west-lake.svg"),
        ),
    ] {
        fs::write(folder.join(path), content)?;
    }
    let entry = add_existing_space(config, &folder, None)?;
    prefs.recent_pages.insert(
        0,
        RecentPage {
            space_id: entry.id.clone(),
            path: "西湖的清晨.md".into(),
            title: "西湖的清晨".into(),
            opened_at_ms: entry.created_at_ms,
        },
    );
    prefs.guide = Some(Guide {
        space_id: entry.id,
        step: 1,
    });
    save_prefs(config, prefs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        prefs::load_prefs,
        space::{load_registry, remove_space},
    };

    #[test]
    fn sample_is_editable_and_stays_removed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        first_run(root, &mut Prefs::default()).unwrap();
        let mut prefs = load_prefs(root).unwrap();
        let registry = load_registry(root).unwrap();
        let entry = &registry.spaces[0];
        assert_eq!(registry.active_space_id.as_ref(), Some(&entry.id));
        assert_eq!(prefs.guide.as_ref().unwrap().space_id, entry.id);
        let page = Path::new(&entry.path).join(&prefs.recent_pages[0].path);
        assert!(fs::read_to_string(&page)
            .unwrap()
            .contains("assets/west-lake.svg"));
        fs::write(&page, "我的行程").unwrap();
        first_run(root, &mut prefs).unwrap();
        assert_eq!(fs::read_to_string(page).unwrap(), "我的行程");
        remove_space(root, &entry.id).unwrap();
        first_run(root, &mut Prefs::default()).unwrap();
        assert!(load_registry(root).unwrap().spaces.is_empty());
    }
}
