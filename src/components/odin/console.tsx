import React from 'react';
import { useAppData } from '@tanstack/react-start';
import { useGeo } from '@/lib/geo/pref';
import { useCatalog } from '@/lib/odin/catalog';
import { useConjure } from '@/lib/odin/conjure';
import { useModels } from '@/lib/odin/models/index';
import { useRPC } from '@/lib/odin/rpc';
import { useTypes } from '@/lib/odin/types';
import { Button } from '@/components/ui/button';

const Console = ({ status }) => {
  const appData = useAppData();
  const geo = useGeo();
  const catalog = useCatalog();
  const conjure = useConjure();
  const models = useModels();
  const rpc = useRPC();
  const types = useTypes();

  return <div>Console Component</div>;
};

export default Console;